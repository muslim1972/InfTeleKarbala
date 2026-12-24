import { invalidSubmission, blockedSubmission, submitTracked } from '../submissionAudit';
import { formatArabicErrorMessage } from '../../../utils/errorMessageFormatter';
import React, { useState, useEffect } from 'react';
import { FileText, AlertCircle, CheckCircle, Clock, Edit2, ChevronDown, ChevronUp, Network, UserCheck, Info } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { useEmployeeData } from '../../../hooks/useEmployeeData';
import { supabase } from '../../../lib/supabase';
import { smoothScrollToId } from '../../../hooks/useSmoothScroll';

import { notifyRequestRecipients } from '../notifyRequestRecipients';
import EditLeaveRequestForm from './EditLeaveRequestForm';
import { DateInput } from '../../../components/ui/DateInput';
import { type LeaveType } from './LeaveTypeSelector';
import LeaveSupportingImages from './LeaveSupportingImages';
import { LeaveBalanceCard } from './LeaveBalanceCard';
import { LeavePayToggle } from './LeavePayToggle';
import { LeaveTypeInfoAlert } from './LeaveTypeInfoAlert';
import { SubstituteSelector, type SubstituteEmployee } from './SubstituteSelector';
import { LeaveArchiveList } from './LeaveArchiveList';

const getLeaveTypeName = (type: string) => {
  switch (type) {
      case 'sick': return 'إجازة مرضية';
      case 'dispatch': return 'إيفاد';
      case 'long_regular': return 'إجازة اعتيادية طويلة';
      case 'long_sick': return 'إجازة مرضية طويلة';
      default: return 'إجازة';
  }
};

const HOLIDAYS = [
  { m: 1, d: 1, name: 'رأس السنة الميلادية' },
  { m: 1, d: 6, name: 'عيد الجيش العراقي' },
  { m: 3, d: 16, name: 'ذكرى قصف حلبجة' },
  { m: 3, d: 21, name: 'عيد نوروز' },
  { m: 5, d: 1, name: 'عيد العمال العالمي' }
];

const isProhibitedDay = (dateStr: string) => {
  if (!dateStr) return { prohibited: false };
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return { prohibited: false };
  const date = new Date(Date.UTC(y, m - 1, d));
  const day = date.getUTCDay(); // 0 = Sunday, 1 = Monday, ..., 5 = Friday, 6 = Saturday

  // Weekends: Friday (5) and Saturday (6)
  if (day === 5) return { prohibited: true, reason: 'يوم جمعة' };
  if (day === 6) return { prohibited: true, reason: 'يوم سبت' };

  const holiday = HOLIDAYS.find(h => h.m === m && h.d === d);
  if (holiday) return { prohibited: true, reason: holiday.name };

  return { prohibited: false };
};

interface LeaveRequestFormProps {
  onSuccess?: () => void;
  /** الاعتيادية 1–9 والزمنية والواجب لها نماذجها المستقلة */
  initialLeaveType: Exclude<LeaveType, 'regular' | 'time_off' | 'duty'>;
}

const LeaveRequestForm: React.FC<LeaveRequestFormProps> = ({ onSuccess, initialLeaveType }) => {
  const { user } = useAuth();
  const { data: employeeData, isLoading, invalidateCache } = useEmployeeData(user?.id);
  const financialData = employeeData?.financialData;

  const [formData, setFormData] = useState({
    leaveType: initialLeaveType as LeaveType,
    startDate: initialLeaveType === 'long_regular' ? '' : new Date().toISOString().split('T')[0],
    daysCount: initialLeaveType === 'long_regular' ? 10 : 1,
    destination: '', // For dispatch/duty
    withPay: true, // For long leaves
    supportingImageUrls: [] as string[],
    reason: '',
    supervisorId: null as string | null,
    approvalChain: [] as string[],
  });

  const [endDate, setEndDate] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [showBalanceError, setShowBalanceError] = useState(false);
  const [balanceErrorMessage, setBalanceErrorMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [substitute, setSubstitute] = useState<SubstituteEmployee | null>(null);

  const [managerInfo, setManagerInfo] = useState<{ id: string, name: string, names?: string[], isTopManagerSelf?: boolean } | null>(null);
  const [loadingManager, setLoadingManager] = useState(true);

  // Roster Smart Schedule State
  interface RosterShiftOption {
    id: string;
    label: string;
    days: number;
    description: string;
  }
  const [userSchedule, setUserSchedule] = useState<any>(null);
  const [rosterNotice, setRosterNotice] = useState<{ type: 'warning' | 'info'; text: string } | null>(null);
  const [availableShiftOptions, setAvailableShiftOptions] = useState<RosterShiftOption[]>([]);
  const [selectedShiftOptionId, setSelectedShiftOptionId] = useState<string | null>(null);

  useEffect(() => {
    if (!user?.id) return;
    supabase
      .from('profiles')
      .select('work_schedule_id')
      .eq('id', user.id)
      .single()
      .then(async ({ data: prof }) => {
        if (prof?.work_schedule_id) {
          const { data: sch } = await supabase
            .from('work_schedules')
            .select('*, days:work_schedule_days(*)')
            .eq('id', prof.work_schedule_id)
            .single();
          if (sch) setUserSchedule(sch);
        }
      });
  }, [user?.id]);

  useEffect(() => {
    if (!userSchedule || userSchedule.type !== 'roster' || !formData.startDate) {
      setRosterNotice(null);
      setAvailableShiftOptions([]);
      setSelectedShiftOptionId(null);
      return;
    }

    const dateObj = new Date(formData.startDate);
    const dayOfWeek = dateObj.getDay();
    const daySchedule = userSchedule.days?.find((d: any) => d.day_of_week === dayOfWeek);

    const isMorning = daySchedule?.is_morning ?? false;
    const isEvening = daySchedule?.is_evening ?? false;
    const isNight = daySchedule?.is_night ?? false;
    const hasShifts = isMorning || isEvening || isNight;
    const isRest = daySchedule?.is_rest_day ?? !hasShifts;

    if (isRest) {
      setRosterNotice({
        type: 'warning',
        text: '⚠️ هذا اليوم هو يوم تعويضية في جدول مناوبتك ولا يتطلب تقديم إجازة.'
      });
      setAvailableShiftOptions([]);
      setSelectedShiftOptionId(null);
      return;
    }

    const options: RosterShiftOption[] = [];

    // 1. حالة مسائي + خفر (حالة المناوبة الممتدة 17 ساعة)
    if (isEvening && isNight && !isMorning) {
      options.push(
        { id: 'evening_only', label: 'المسائي فقط', days: 1, description: 'إعفاء من الشفت المسائي (يبقى شفت الخفر مطلوباً منك)' },
        { id: 'night_only', label: 'الخفر فقط', days: 2, description: 'إعفاء من شفت الخفر (يبقى الشفت المسائي مطلوباً منك)' },
        { id: 'full_day', label: 'كامل اليوم (مسائي + خفر)', days: 3, description: 'إعفاء شامل وتام من الحضور لكامل اليوم (3 أيام)' }
      );
      setRosterNotice({
        type: 'info',
        text: 'ℹ️ جدول مناوبتك لهذا اليوم يتضمن (مسائي + خفر): إما إجازة يوم واحد للمسائي، أو يومين للخفر، أو 3 أيام لإعفائك من الحضور لهذا اليوم بالكامل.'
      });
    }
    // 2. حالة صباحي + مسائي
    else if (isMorning && isEvening && !isNight) {
      options.push(
        { id: 'morning_only', label: 'الصباحي فقط', days: 1, description: 'إعفاء من الشفت الصباحي (يبقى الشفت المسائي مطلوباً)' },
        { id: 'evening_only', label: 'المسائي فقط', days: 1, description: 'إعفاء من الشفت المسائي (يبقى الشفت الصباحي مطلوباً)' },
        { id: 'full_day', label: 'كامل اليوم (صباحي + مسائي)', days: 2, description: 'إعفاء شامل من الحضور لكلا الشفتين (2 يوم)' }
      );
      setRosterNotice({
        type: 'info',
        text: 'ℹ️ جدول مناوبتك لهذا اليوم يتضمن (صباحي + مسائي = 2 يوم): اختر يوماً واحداً لأحد الشفتين، أو يومين لإعفائك من الاثنين معاً.'
      });
    }
    // 3. حالة صباحي + خفر
    else if (isMorning && isNight && !isEvening) {
      options.push(
        { id: 'morning_only', label: 'الصباحي فقط', days: 1, description: 'إعفاء من الشفت الصباحي (يبقى شفت الخفر مطلوباً)' },
        { id: 'night_only', label: 'الخفر فقط', days: 2, description: 'إعفاء من شفت الخفر (يبقى الشفت الصباحي مطلوباً)' },
        { id: 'full_day', label: 'كامل اليوم (صباحي + خفر)', days: 3, description: 'إعفاء شامل وتام من الحضور لهذا اليوم (3 أيام)' }
      );
      setRosterNotice({
        type: 'info',
        text: 'ℹ️ جدول مناوبتك لهذا اليوم يتضمن (صباحي + خفر = 3 أيام): اختر يوماً للصباحي، أو يومين للخفر، أو 3 أيام للإعفاء التام.'
      });
    }
    // 4. حالة صباحي + مسائي + خفر (نوبة 24 ساعة تلفيقية)
    else if (isMorning && isEvening && isNight) {
      options.push(
        { id: 'morning_only', label: 'الصباحي فقط', days: 1, description: 'إعفاء من الصباحي فقط (1 يوم)' },
        { id: 'evening_only', label: 'المسائي فقط', days: 1, description: 'إعفاء من المسائي فقط (1 يوم)' },
        { id: 'night_only', label: 'الخفر فقط', days: 2, description: 'إعفاء من شفت الخفر فقط (2 يوم)' },
        { id: 'morning_evening', label: 'صباحي + مسائي', days: 2, description: 'إعفاء من الصباحي والمسائي معاً (2 يوم)' },
        { id: 'evening_night', label: 'مسائي + خفر', days: 3, description: 'إعفاء من المسائي والخفر معاً (3 أيام)' },
        { id: 'full_day', label: 'كامل النوبة (24 ساعة)', days: 4, description: 'إعفاء شامل وتام من الحضور (4 أيام)' }
      );
      setRosterNotice({
        type: 'info',
        text: 'ℹ️ هذا اليوم يتضمن دواماً كاملاً (صباحي + مسائي + خفر = 4 أيام قانونية). حدد الشفت المطلوب لإجازتك.'
      });
    }
    // 5. حالة خفر فقط
    else if (isNight) {
      options.push(
        { id: 'night_only', label: 'شفت الخفر', days: 2, description: 'شفت الخفر نوبة ممتدة تعادل يومين قانونيين ولا تتجزأ (2 يوم)' }
      );
      setRosterNotice({
        type: 'info',
        text: 'ℹ️ جدول مناوبتك لهذا اليوم يتضمن شفت خفر (وزنه يومان قانونيان = 2 يوم). لا تتجزأ إجازة الخفر إلى يوم واحد.'
      });
    }
    // 6. حالة صباحي فقط
    else if (isMorning) {
      options.push(
        { id: 'morning_only', label: 'الشفت الصباحي', days: 1, description: 'إعفاء من الشفت الصباحي (1 يوم)' }
      );
      setRosterNotice(null);
    }
    // 7. حالة مسائي فقط
    else if (isEvening) {
      options.push(
        { id: 'evening_only', label: 'الشفت المسائي', days: 1, description: 'إعفاء من الشفت المسائي (1 يوم)' }
      );
      setRosterNotice(null);
    }

    setAvailableShiftOptions(options);

    // ضبط تلقائي إذا كان هناك خيار وحيد أو إذا كان افتراضياً
    if (options.length === 1) {
      setSelectedShiftOptionId(options[0].id);
      setFormData(prev => ({ ...prev, daysCount: options[0].days }));
    }
  }, [formData.startDate, userSchedule]);

  const handleSelectShiftOption = (opt: RosterShiftOption) => {
    setSelectedShiftOptionId(opt.id);
    setFormData(prev => ({
      ...prev,
      daysCount: opt.days
    }));
    setError(null);
  };

  // Latest request logic
  const [latestRequest, setLatestRequest] = useState<any>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [isCancelingEdit, setIsCancelingEdit] = useState(false);

  const [isFormExpanded, setIsFormExpanded] = useState(false);

  useEffect(() => {
    if (isFormExpanded) {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          smoothScrollToId('leave-request-form-header', 15);
        });
      });
    }
  }, [isFormExpanded]);

  // مزامنة نوع الإجازة الأولي عند تغييره من الخارج
  useEffect(() => {
    if (initialLeaveType && initialLeaveType !== formData.leaveType) {
      setFormData(prev => ({ ...prev, leaveType: initialLeaveType }));
    }
  }, [initialLeaveType]);

  const fetchLatestRequest = async () => {
    if (!user) return;
    try {
      const currentType = formData.leaveType;
      const relevantTypes = (currentType === 'sick' || currentType === 'long_sick')
        ? ['sick', 'long_sick']
        : [currentType];

      const { data, error } = await supabase
        .from('leave_requests')
        .select('*')
        .eq('user_id', user.id)
        .in('leave_type', relevantTypes)
        .neq('with_request', false)
        .eq('is_mandatory', false)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!error) {
        setLatestRequest(data || null);
      }
    } catch (err) {
      console.error('Error fetching latest request:', err);
    }
  };

  useEffect(() => {
    fetchLatestRequest();
  }, [user?.id, formData.leaveType, success]); // refetch on leaveType change or success

  // Realtime subscription for latest request and balance
  useEffect(() => {
    if (!user) return;

    const channel = supabase
      .channel(`leave_request_updates_${user.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'leave_requests',
          filter: `user_id=eq.${user.id}`
        },
        () => {
          fetchLatestRequest();
          invalidateCache();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [user?.id, invalidateCache]);

  // Auto-calculate Supervisor based on hierarchy
  useEffect(() => {
    const fetchManager = async () => {
      if (!user) return;
      try {
        setLoadingManager(true);
        // استدعاء دالة العقل المركزي لحساب سلسلة الصعود الهرمي NTF-R01..02
        const { data: chainRows, error: chainErr } = await supabase
          .rpc('core_resolve_approval_chain', { p_user_id: user.id });

        if (chainErr) {
          console.error("Error calling core_resolve_approval_chain:", chainErr);
          setLoadingManager(false);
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
            names: names,
            isTopManagerSelf: isTopSelf
          });
          setFormData(prev => ({ ...prev, supervisorId: chain[0], approvalChain: chain }));
        }
      } catch (err) {
        console.error("Error fetching manager for routing:", err);
      } finally {
        setLoadingManager(false);
      }
    };

    fetchManager();
  }, [user?.id]);

  // Calculate expected return date automatically (with auto-adjustment)
  useEffect(() => {
    if (formData.startDate) {
      if (formData.leaveType === 'dispatch') {
        // Dispatch duration is unknown initially, but we can set a placeholder or same day
        setEndDate(formData.startDate);
        return;
      }

      if (formData.daysCount > 0) {
        // تاريخ النهاية الشامل: يوم البداية + (عدد الأيام - 1) ليكون من ... إلى شاملاً كافة أيام الإجازة
        const [y, m, d] = formData.startDate.split('-').map(Number);
        const end = new Date(Date.UTC(y, m - 1, d + (formData.daysCount - 1)));
        setEndDate(end.toISOString().split('T')[0]);
      } else {
        setEndDate('');
      }
    } else {
      setEndDate('');
    }
  }, [formData.startDate, formData.daysCount, formData.leaveType, userSchedule]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (user?.is_retired) {
      blockedSubmission(user?.id, formData.leaveType, formData.startDate, 'restricted');
      setError('الحساب في وضع الأرشيف (محال للتقاعد) — لا يمكن تقديم طلبات إجازة جديدة.');
      return;
    }
    const isLongRegular = formData.leaveType === 'long_regular';
    if ((!isLongRegular && !formData.startDate) || !formData.reason) {
      blockedSubmission(user?.id, formData.leaveType, formData.startDate, 'required');
      setError('يرجى تعبئة جميع الحقول المطلوبة بشكل صحيح.');
      return;
    }
    
    // Validate based on type
    if (['long_regular', 'sick', 'long_sick'].includes(formData.leaveType) && formData.daysCount <= 0) {
      blockedSubmission(user?.id, formData.leaveType, formData.startDate, 'duration');
      setError('يرجى إدخال عدد أيام صحيح.');
      return;
    }
    
    if (!isLongRegular && formData.startDate < today) {
      blockedSubmission(user?.id, formData.leaveType, formData.startDate, 'timing');
      setError('لا يمكن أن يكون تاريخ بدء الإجازة في الماضي.');
      return;
    }
    if (formData.leaveType === 'long_regular' && formData.daysCount < 10) {
      blockedSubmission(user?.id, formData.leaveType, formData.startDate, 'duration');
      setError('الإجازة الاعتيادية الطويلة تبدأ من 10 أيام فما فوق (من 1 إلى 9 أيام تُقدّم كإجازة اعتيادية).');
      return;
    }
    if (formData.leaveType === 'sick' && formData.daysCount > 21) {
      blockedSubmission(user?.id, formData.leaveType, formData.startDate, 'duration');
      setError('الإجازة المرضية يجب أن لا تتجاوز 21 يوماً. للمدد الأطول اختر مرضية طويلة.');
      return;
    }
    if (formData.leaveType === 'long_sick' && formData.daysCount <= 21) {
      blockedSubmission(user?.id, formData.leaveType, formData.startDate, 'duration');
      setError('الإجازة المرضية الطويلة يجب أن تتجاوز 21 يوماً.');
      return;
    }
    if (formData.leaveType === 'dispatch' && !formData.destination) {
      blockedSubmission(user?.id, formData.leaveType, formData.startDate, 'required');
      setError('يرجى إدخال الجهة أو المكان.');
      return;
    }

    const isRosterUser = userSchedule?.type === 'roster';

    if (!isLongRegular && !isRosterUser) {
      const startCheck = isProhibitedDay(formData.startDate);
      if (startCheck.prohibited) {
        blockedSubmission(user?.id, formData.leaveType, formData.startDate, 'schedule');
        setError(`لا يجوز أن يصادف يوم البداية ${startCheck.reason}.`);
        return;
      }

      if (formData.leaveType === 'sick' && endDate) {
        const endCheck = isProhibitedDay(endDate);
        if (endCheck.prohibited) {
          blockedSubmission(user?.id, formData.leaveType, formData.startDate, 'schedule');
          setError(`لا يجوز أن ينتهي آخر يوم في الإجازة بيوم عطلة (${endCheck.reason}). يمكن أن تقع العطلة في منتصف الإجازة، أما نهايتها فيجب أن تكون في يوم دوام رسمي — يرجى تعديل عدد الأيام.`);
          return;
        }
      }
    }

    if (!formData.supervisorId) {
      blockedSubmission(user?.id, formData.leaveType, formData.startDate, 'manager');
      setError('يرجى اختيار المسؤول المباشر لإرسال الطلب إليه.');
      return;
    }

    if (!substitute) {
      blockedSubmission(user?.id, formData.leaveType, formData.startDate, 'substitute');
      setError('يرجى تحديد موظف بديل من نفس المحافظة ليقوم بتغطية واجبك أثناء التمتع بالإجازة.');
      return;
    }

    setError(null);
    setShowConfirmModal(true);
  };

  const confirmSubmit = async () => {
    if (!user) return;

    setIsSubmitting(true);
    try {
      const isRosterUser = userSchedule?.type === 'roster';
      let finalReason = formData.reason;
      let finalStartDate: string | null = formData.leaveType === 'long_regular' ? null : formData.startDate;
      let finalEndDate: string | null = formData.leaveType === 'long_regular' ? null : (endDate || formData.startDate);

      if (isRosterUser && selectedShiftOptionId) {
        const selectedOpt = availableShiftOptions.find(o => o.id === selectedShiftOptionId);
        if (selectedOpt && !finalReason.includes(selectedOpt.label)) {
          finalReason = `[نوبة: ${selectedOpt.label}] ${finalReason}`;
        }
      }

      // Use RPC function instead of direct insert
      const { data, error: rpcError } = await submitTracked(user?.id, formData.leaveType, finalStartDate, 'submit_typed_leave_request', {
        p_leave_type: formData.leaveType,
        p_start_date: finalStartDate,
        p_end_date: finalEndDate,
        p_days_count: formData.leaveType === 'dispatch' ? 1 : formData.daysCount,
        p_reason: finalReason,
        p_supervisor_id: formData.supervisorId, // First supervisor in the chain
        p_approval_chain: (formData as any).approvalChain || [formData.supervisorId], // Pass the whole chain
        p_time_duration_minutes: null,
        p_destination: formData.leaveType === 'dispatch' ? formData.destination : null,
        p_with_pay: formData.withPay,
        p_supporting_image_urls: formData.supportingImageUrls,
        p_substitute_id: substitute?.id || null
      });

      if (rpcError) throw rpcError;

      // Custom check for logic error from the function (it returns JSON)
      const response = data as any;

      if (!response || !response.success) {
        setBalanceErrorMessage(response?.message || 'تعذر تقديم الطلب، يرجى المحاولة لاحقاً.');
        setShowBalanceError(true);
        setShowConfirmModal(false);
        return;
      }

      setSuccess(true);
      setShowConfirmModal(false);

      void notifyRequestRecipients(response.request_id);

      // Update the cache immediately so user sees the new balance
      await invalidateCache();

      if (onSuccess) onSuccess();

      // Reset form on success
      setFormData(prev => ({ ...prev, startDate: new Date().toISOString().split('T')[0], daysCount: 1, reason: '' }));
      setEndDate('');

    } catch (err: any) {
      console.error('Submission error:', err);
      setError(formatArabicErrorMessage(err, 'حدث خطأ أثناء إرسال الطلب'));
      setShowConfirmModal(false);
    } finally {
      setIsSubmitting(false);
    }
  };

  const leavesBalance = financialData?.remaining_leaves_balance;
  const sickLeavesBalance = financialData?.sick_leaves_balance;
  const unpaidLeavesTotal = financialData?.unpaid_leaves_total ?? 0;
  const expiryDate = financialData?.leaves_balance_expiry_date;

  const today = new Date().toISOString().split('T')[0];

  const parseDateObj = (d: string) => {
    if (!d) return new Date(0);
    const dateOnly = d.split(' ')[0].split('T')[0];
    if (dateOnly.includes('-')) {
        const parts = dateOnly.split('-');
        if (parts[0].length === 4) return new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
        if (parts[2] && parts[2].length >= 4) return new Date(parseInt(parts[2].substring(0, 4)), parseInt(parts[1]) - 1, parseInt(parts[0]));
    }
    if (dateOnly.includes('/')) {
        const parts = dateOnly.split('/');
        if (parts[2] && parts[2].length >= 4) return new Date(parseInt(parts[2].substring(0, 4)), parseInt(parts[1]) - 1, parseInt(parts[0]));
    }
    return new Date(d);
  };

  const todayDate = new Date();
  todayDate.setHours(0, 0, 0, 0);

  const isActiveRequest = (req: any) => {
    if (!req) return false;
    if (req.status === 'rejected') return false;
    if (req.cancellation_status === 'approved') return false;
    
    if (req.cut_date && req.hr_cut_status === 'approved') {
        // cut_date = يوم المباشرة (العودة للعمل) → الإجازة فعلياً انتهت قبله
        return parseDateObj(req.cut_date).getTime() > todayDate.getTime();
    }

    // الإجازة الطويلة قبل تقديم الانفكاك (end_date IS NULL) تبقى فعالة ونشطة لحين إتمامها أو إلغائها
    if (req.leave_type === 'long_regular' && !req.end_date) {
        return true;
    }
    
    // end_date = آخر يوم إجازة (شامل) → الإجازة فعالة في هذا اليوم
    return parseDateObj(req.end_date).getTime() >= todayDate.getTime();
  };

  const showLatestRequest = latestRequest && isActiveRequest(latestRequest);
  const canModifyLatest = showLatestRequest && latestRequest.status !== 'rejected' && latestRequest.modification_type !== 'canceled' && (!latestRequest.end_date || parseDateObj(latestRequest.end_date).getTime() >= todayDate.getTime());
  const isLongRegularLocked = formData.leaveType === 'long_regular'
    && Boolean(latestRequest && latestRequest.leave_type === 'long_regular' && isActiveRequest(latestRequest));

  if (isEditing && latestRequest) {
    return (
      <EditLeaveRequestForm
        request={latestRequest}
        initialCanceling={isCancelingEdit}
        onCancelEdit={() => { setIsEditing(false); setIsCancelingEdit(false); }}
        onSuccess={async () => {
          setIsEditing(false);
          setIsCancelingEdit(false);
          await invalidateCache(); // Refresh balance after cancel/edit
          fetchLatestRequest();
        }}
      />
    );
  }

  return (
    <div className="space-y-4">
      {/* Latest Request banner */}
      {showLatestRequest && (
        <div className={`p-4 rounded-2xl border flex items-center justify-between backdrop-blur-sm transition-all duration-300 ${canModifyLatest ? 'bg-gradient-to-r from-indigo-50 to-purple-50 border-indigo-200/60 dark:from-indigo-900/20 dark:to-purple-900/20 dark:border-indigo-800/50' : 'bg-gray-50/80 border-gray-200/60 dark:bg-slate-800/50 dark:border-slate-700/50'}`}>
          <div>
            <p className="text-sm font-bold text-gray-800 dark:text-gray-200 mb-1 flex items-center gap-2">
              <Clock size={14} className="text-indigo-500" />
              {formData.leaveType === 'sick' || formData.leaveType === 'long_sick' ? (
                <span>{latestRequest.status === 'pending' ? 'طلب إجازة مرضية (قيد الانتظار)' : 'إجازة مرضية حالية معتمدة'}</span>
              ) : formData.leaveType === 'long_regular' ? (
                <span>{latestRequest.status === 'pending' ? 'طلب إجازة اعتيادية (قيد الانتظار)' : 'إجازة اعتيادية حالية معتمدة'}</span>
              ) : (
                <span>أحدث طلب إجازة ({getLeaveTypeName(latestRequest.leave_type)})</span>
              )}
              {latestRequest.modification_type === 'canceled' && (
                <span className={`font-bold text-xs px-2 py-0.5 rounded-full ${latestRequest.status === 'canceled' ? 'text-red-500 bg-red-50 dark:bg-red-900/30' : 'text-amber-500 bg-amber-50 dark:bg-amber-900/30'}`}>
                  {latestRequest.status === 'canceled' ? 'ملغاة نهائياً' : 'بانتظار الموافقة على الإلغاء'}
                </span>
              )}
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {latestRequest.start_date && latestRequest.end_date
                ? `من ${latestRequest.start_date} إلى ${latestRequest.end_date} (${latestRequest.days_count} يوم)`
                : `(${latestRequest.days_count} يوم) — بانتظار تقديم طلب الانفكاك`}
              <span className={`mx-2 px-2 py-0.5 rounded-full text-xs font-bold ${
                latestRequest.status === 'pending' ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' :
                latestRequest.status === 'approved' ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300' :
                latestRequest.status === 'canceled' ? 'bg-gray-100 text-gray-700 dark:bg-gray-900/30 dark:text-gray-300' :
                'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300'
              }`}>
                {latestRequest.status === 'pending' ? 'قيد الانتظار' :
                 latestRequest.status === 'approved' ? 'موافق عليه' :
                 latestRequest.status === 'canceled' ? 'ملغاة' :
                 'مرفوض'}
              </span>
            </p>
          </div>
          {canModifyLatest && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => { setIsCancelingEdit(false); setIsEditing(true); }}
                className="flex items-center gap-1.5 bg-gradient-to-r from-indigo-600 to-purple-600 text-white px-3.5 py-2 rounded-xl text-xs sm:text-sm font-medium hover:from-indigo-700 hover:to-purple-700 transition-all shadow-lg shadow-indigo-500/20 active:scale-95"
              >
                <Edit2 size={14} />
                تعديل
              </button>
              {(!latestRequest.start_date || new Date().toISOString().split('T')[0] < latestRequest.start_date) && (
                <button
                  type="button"
                  onClick={() => { setIsCancelingEdit(true); setIsEditing(true); }}
                  className="flex items-center gap-1.5 bg-red-50 hover:bg-red-100 text-red-600 dark:bg-red-900/30 dark:hover:bg-red-900/50 dark:text-red-300 border border-red-200 dark:border-red-800/50 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all active:scale-95"
                >
                  طلب إلغاء
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Smart Balance Card */}
      <LeaveBalanceCard
        leaveType={formData.leaveType}
        regularBalance={leavesBalance}
        sickBalance={sickLeavesBalance}
        unpaidLeavesTotal={unpaidLeavesTotal}
        expiryDate={expiryDate}
        isLoading={isLoading}
      />

      {/* Form Section - Collapsible */}
      <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-sm border border-gray-100 dark:border-slate-700 overflow-hidden">
        <button
          id="leave-request-form-header"
          type="button"
          disabled={isLongRegularLocked}
          onClick={() => {
            if (!isLongRegularLocked) setIsFormExpanded(!isFormExpanded);
          }}
          className={`w-full flex items-center justify-between p-5 focus:outline-none transition-colors ${isLongRegularLocked ? 'opacity-50 cursor-not-allowed bg-gray-50 dark:bg-slate-800/60' : 'hover:bg-gray-50/50 dark:hover:bg-slate-700/30'}`}
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center text-white shadow-md shadow-blue-500/20">
              <FileText size={18} />
            </div>
            <div className="text-right">
              <h2 className="text-base font-bold text-gray-800 dark:text-white">
                {formData.leaveType === 'long_regular' ? 'نموذج طلب إجازة طويلة أكثر من 9 أيام' : 'نموذج طلب إجازة'}
              </h2>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {isLongRegularLocked
                  ? 'لديك إجازة طويلة قائمة — لا يمكن تقديم طلب جديد قبل إتمامها أو إلغائها'
                  : 'تقديم طلب إجازة جديد'}
              </p>
            </div>
          </div>
          <div className={`p-2 rounded-full transition-all duration-300 ${isFormExpanded && !isLongRegularLocked ? 'bg-blue-100 dark:bg-blue-900/30 text-blue-600' : 'bg-gray-100 dark:bg-slate-700 text-gray-500'}`}>
            {isFormExpanded && !isLongRegularLocked ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
          </div>
        </button>

        {isFormExpanded && !isLongRegularLocked && (
          <div className="px-5 pb-6 animate-in slide-in-from-top-2 duration-200">
            <div className="border-t border-gray-100 dark:border-slate-700 pt-5">

        {success ? (
          <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-xl p-6 text-center">
            <div className="w-14 h-14 bg-green-100 dark:bg-green-800 rounded-full flex items-center justify-center mx-auto mb-4">
              <CheckCircle size={28} className="text-green-600 dark:text-green-400" />
            </div>
            <h3 className="text-lg font-bold text-green-800 dark:text-green-300 mb-2">تم تقديم الطلب بنجاح</h3>
            <p className="text-green-600 dark:text-green-400 mb-6 text-sm leading-relaxed">
              {substitute ? (
                <>
                  تم إرسال طلب التكليف كبديل إلى الزميل (<span className="font-bold text-gray-900 dark:text-white">{substitute.fullName}</span>) للموافقة أولاً.
                  فور موافقته، سيُحوَّل طلب الإجازة تلقائياً إلى مسؤولك المباشر للاعتماد.
                </>
              ) : (
                'تم إرسال الطلب إلى المسؤول المباشر للموافقة. ستصلك الإجابة قريباً.'
              )}
            </p>
            <button
              onClick={() => { setSuccess(false); setSubstitute(null); }}
              className="bg-green-600 text-white px-6 py-2 rounded-xl hover:bg-green-700 transition shadow-lg shadow-green-500/20"
            >
              تقديم طلب جديد
            </button>
          </div>
        ) : (
          <form onInvalidCapture={e=>invalidSubmission(e.currentTarget, user?.id, formData.leaveType, formData.startDate)} onSubmit={handleSubmit} className="space-y-5">
            {user?.is_retired && (
              <div className="p-4 rounded-2xl bg-amber-500/15 border-2 border-amber-500/40 text-amber-900 dark:text-amber-200 text-center space-y-2">
                <div className="font-bold text-sm flex items-center justify-center gap-2">
                  <span className="text-xl">🎖️</span>
                  <span>الحساب في وضع الأرشيف (محال للتقاعد)</span>
                </div>
                <p className="text-xs text-amber-800 dark:text-amber-300">
                  أنتم معفون رسمياً من الدوام ولا يمكن تقديم طلبات إجازة جديدة. يمكنكم استعراض سجلاتكم السابقة فقط.
                </p>
              </div>
            )}
            
            {formData.leaveType !== 'long_regular' && (
              <LeaveTypeInfoAlert leaveType={formData.leaveType} />
            )}

            {/* Automatic Routing Info */}
            <div className={`p-4 rounded-xl border flex items-center justify-between \${managerInfo ? 'bg-blue-50 dark:bg-slate-900/50 border-blue-100 dark:border-blue-900/50' : 'bg-red-50 dark:bg-red-900/20 border-red-100 dark:border-red-900/30'}`}>
              <div className="flex-1">
                <span className={`block text-sm font-bold mb-1 ${managerInfo ? 'text-blue-600 dark:text-blue-400' : 'text-red-600 dark:text-red-400'}`}>
                  توجيه الطلب تلقائياً إلى:
                </span>
                {loadingManager ? (
                  <span className="text-gray-500 flex items-center gap-2 text-sm"><Clock className="w-4 h-4 animate-spin" /> جاري تحديد المسؤول من الهيكلية...</span>
                ) : managerInfo ? (
                  <div className="space-y-3 mt-2">
                    {managerInfo.names ? (
                      managerInfo.names.map((n, i) => (
                        <div key={i} className="text-gray-900 dark:text-gray-100 font-medium flex items-center gap-2">
                          <UserCheck className="w-4 h-4 text-blue-500" />
                          <span>المستوى {i + 1}: {n}</span>
                        </div>
                      ))
                    ) : (
                      <div className="text-gray-900 dark:text-gray-100 font-medium flex items-center gap-2">
                        <UserCheck className="w-4 h-4 text-blue-500" />
                        <span>{managerInfo.name}</span>
                      </div>
                    )}
                    {managerInfo.isTopManagerSelf && (
                      <div className="mt-2 p-3 bg-blue-50 border border-blue-200 text-blue-800 dark:bg-blue-900/30 dark:border-blue-800 dark:text-blue-300 rounded-lg text-xs leading-relaxed font-semibold">
                        حيث أنه لا توجد في التطبيق جهة عليا لحد الان فتم اعادة عرض الطلب عليك . يرجى ابداء الرأي . مع التقدير
                      </div>
                    )}
                  </div>
                ) : (
                  <span className="text-red-500 font-medium text-sm">
                    ⚠️ لم يتم تحديد قسم أو مسؤول مباشر لك في الهيكلية الإدارية، راجع الإدارة.
                  </span>
                )}
              </div>
              <Network className={`w-10 h-10 \${managerInfo ? 'text-blue-200 dark:text-blue-800' : 'text-red-200 dark:text-red-800/50'}`} />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {/* Start Date / Time (محذوف في الإجازة الاعتيادية الطويلة لأن تاريخها يُحدد لاحقاً بطلب الانفكاك) */}
              {formData.leaveType !== 'long_regular' && (
              <div>
                  <>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      تاريخ {formData.leaveType === 'dispatch' ? 'الإيفاد' : 'البداية'}
                    </label>
                    <DateInput
                      value={formData.startDate}
                      onChange={(dateStr) => setFormData({ ...formData, startDate: dateStr })}
                      min={today}
                      required
                    />
                    {rosterNotice && (
                      <div className={`mt-2.5 p-3 rounded-xl border text-xs leading-relaxed font-bold flex items-start gap-2 animate-in fade-in duration-200 ${
                        rosterNotice.type === 'warning'
                          ? 'bg-amber-50 text-amber-900 border-amber-200 dark:bg-amber-950/30 dark:text-amber-300 dark:border-amber-800'
                          : 'bg-blue-50 text-blue-900 border-blue-200 dark:bg-blue-950/30 dark:text-blue-300 dark:border-blue-800'
                      }`}>
                        <Info className="w-4 h-4 shrink-0 text-current mt-0.5" />
                        <span>{rosterNotice.text}</span>
                      </div>
                    )}

                    {/* خيارات الشفتات التفاعلية للمناوبين */}
                    {availableShiftOptions.length > 1 && (
                      <div className="mt-3 p-3.5 bg-gradient-to-br from-indigo-50/70 to-blue-50/70 dark:from-indigo-950/20 dark:to-blue-950/20 border border-indigo-200/70 dark:border-indigo-800/40 rounded-xl space-y-2 animate-in fade-in duration-200">
                        <label className="block text-xs font-bold text-indigo-950 dark:text-indigo-200">
                          🎯 حدد الشفت المراد طلب إجازة له في هذا اليوم:
                        </label>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          {availableShiftOptions.map((opt) => {
                            const isSelected = selectedShiftOptionId === opt.id || (formData.daysCount === opt.days && !selectedShiftOptionId && opt.id === 'full_day');
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => handleSelectShiftOption(opt)}
                                className={`text-right p-3 rounded-xl border text-xs transition-all ${
                                  isSelected
                                    ? 'bg-gradient-to-r from-indigo-600 to-blue-600 text-white border-indigo-600 shadow-md font-bold scale-[1.02]'
                                    : 'bg-white dark:bg-slate-800 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-slate-700 hover:border-indigo-300 hover:bg-indigo-50/30'
                                }`}
                              >
                                <div className="flex items-center justify-between mb-1.5">
                                  <span className="font-bold text-sm">{opt.label}</span>
                                  <span className={`px-2 py-0.5 rounded-full text-[11px] font-black ${
                                    isSelected ? 'bg-white/20 text-white' : 'bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300'
                                  }`}>
                                    {opt.days} {opt.days === 1 ? 'يوم' : opt.days === 2 ? 'يومان' : 'أيام'}
                                  </span>
                                </div>
                                <p className={`text-[11px] leading-relaxed ${isSelected ? 'text-indigo-100' : 'text-gray-500 dark:text-gray-400'}`}>
                                  {opt.description}
                                </p>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </>
              </div>
              )}

              {/* Days Count */}
              {formData.leaveType !== 'dispatch' && (
                <div className={`space-y-4 ${formData.leaveType === 'long_regular' ? 'md:col-span-2' : ''}`}>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      عدد الأيام {formData.leaveType === 'long_regular' && <span className="text-xs text-indigo-600 dark:text-indigo-400">(تبدأ من 10 أيام فأكثر)</span>}
                    </label>
                    <input
                      type="number"
                      min={formData.leaveType === 'long_regular' ? 10 : formData.leaveType === 'long_sick' ? 22 : 1}
                      required
                      value={formData.daysCount}
                      onChange={(e) => {
                        const val = parseInt(e.target.value) || 0;
                        setError(null);
                        setFormData({ ...formData, daysCount: val });
                      }}
                      className="w-full px-4 py-3 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition"
                    />
                  </div>

                  <LeavePayToggle
                    leaveType={formData.leaveType}
                    withPay={formData.withPay}
                    onToggle={(withPay) => setFormData({ ...formData, withPay })}
                    balance={['sick', 'long_sick'].includes(formData.leaveType) ? sickLeavesBalance : leavesBalance}
                    daysCount={formData.daysCount}
                  />
                </div>
              )}

              {/* Destination */}
              {formData.leaveType === 'dispatch' && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    الجهة أو المكان
                  </label>
                  <input
                    type="text"
                    required
                    value={formData.destination}
                    onChange={(e) => setFormData({ ...formData, destination: e.target.value })}
                    className="w-full px-4 py-3 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition"
                    placeholder="مثال: وزارة التعليم، محافظة بغداد..."
                  />
                </div>
              )}
            </div>

            {/* Substitute Employee Selection */}
            <div className="pt-2">
              <SubstituteSelector
                selectedSubstitute={substitute}
                onSelect={setSubstitute}
                required={true}
                label="الموظف البديل المكلف بتغطية واجبك أثناء الإجازة"
                helpText="يلزم تحديد موظف بديل من نفس المحافظة ليقوم بتغطية واجبك أثناء تمتعك بالإجازة. سيتلقى إشعاراً فورياً للموافقة قبل توجيه الطلب للمسؤولين."
              />
            </div>

            {/* Reason */}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                السبب / التفاصيل
              </label>
              <textarea
                required
                rows={3}
                value={formData.reason}
                onChange={(e) => setFormData({ ...formData, reason: e.target.value })}
                className="w-full px-4 py-3 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition resize-none"
                placeholder="أذكر سبب الطلب أو التفاصيل..."
              />
            </div>

            {/* Images Uploader (Optional) */}
              <LeaveSupportingImages 
                maxImages={3}
                onImagesChange={(urls) => setFormData({ ...formData, supportingImageUrls: urls })} 
              />

            {error && (
              <div className="p-3 bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 rounded-lg text-sm flex items-center gap-2">
                <AlertCircle size={16} />
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={isSubmitting || !!user?.is_retired}
              className="w-full bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white font-bold py-3.5 rounded-xl shadow-lg shadow-blue-500/25 transition-all transform active:scale-[0.98] disabled:opacity-70 disabled:cursor-not-allowed"
            >
              {user?.is_retired ? 'الحساب في وضع الأرشيف (محال للتقاعد)' : isSubmitting ? 'جاري الإرسال...' : substitute ? 'إرسال طلب التكليف للبديل' : 'إرسال الطلب للمسؤول'}
            </button>
          </form>
        )}

            </div>
          </div>
        )}
      </div>

      {/* Confirmation Modal */}
      {showConfirmModal && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center p-4 pb-28 md:pb-32 overflow-y-auto bg-black/50 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 w-full max-w-md shadow-2xl scale-100 max-h-[calc(100vh-9rem)] overflow-y-auto">
            <h3 className="text-xl font-bold text-gray-900 dark:text-white mb-4">تأكيد إرسال الطلب</h3>
            <p className="text-gray-600 dark:text-gray-300 mb-4">
              هل أنت متأكد من صحة المعلومات المدخلة؟
              <br />
              <span className="font-semibold block mt-2 text-blue-600 dark:text-blue-400">
                {formData.leaveType === 'long_regular'
                  ? `المدة: ${formData.daysCount} يوم (تُحدد المباشرة والانفكاك لاحقاً)`
                  : `البداية: ${formData.startDate} | المدة: ${formData.daysCount} يوم`}
              </span>
              {substitute && (
                <span className="block mt-3 p-3 bg-blue-50 dark:bg-blue-900/30 border border-blue-200 dark:border-blue-800 rounded-xl text-sm text-blue-900 dark:text-blue-200">
                  <strong>الموظف البديل المكلف:</strong> {substitute.fullName}
                  <span className="block text-xs text-blue-700 dark:text-blue-300 mt-1">
                    ℹ️ سيتم إرسال إشعار فوري للبديل للموافقة أولاً، ولن يُحوَّل الطلب للمسؤولين إلا بعد موافقته.
                  </span>
                </span>
              )}
              {leavesBalance !== undefined && formData.daysCount > leavesBalance && (
                <span className="block mt-4 p-3 bg-amber-50 border border-amber-200 text-amber-800 dark:bg-amber-900/30 dark:border-amber-800/50 dark:text-amber-300 rounded-lg text-sm flex items-start gap-2">
                  <AlertCircle size={18} className="shrink-0 mt-0.5" />
                  <span>
                    <strong>⚠️ الرصيد غير كافي.</strong> سيتم احتساب ({formData.daysCount - leavesBalance}) أيام منها كإجازة بدون راتب.
                    <br />
                    اضغط <strong>نعم، أرسل</strong> في حالة الموافقة أو <strong>تراجع</strong> للإلغاء.
                  </span>
                </span>
              )}
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => setShowConfirmModal(false)}
                className="flex-1 px-4 py-2 border border-gray-300 dark:border-slate-600 text-gray-700 dark:text-gray-200 rounded-lg hover:bg-gray-50 dark:hover:bg-slate-700 transition"
              >
                تراجع
              </button>
              <button
                onClick={confirmSubmit}
                disabled={isSubmitting}
                className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition shadow-lg shadow-blue-500/30"
              >
                {isSubmitting ? 'جاري التأكيد...' : 'نعم، أرسل'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Balance Error Modal */}
      {showBalanceError && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center p-4 pb-28 md:pb-32 overflow-y-auto bg-black/50 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 w-full max-w-md shadow-2xl border-2 border-red-500/20 max-h-[calc(100vh-9rem)] overflow-y-auto">
            <div className="w-12 h-12 bg-red-100 dark:bg-red-900/30 rounded-full flex items-center justify-center mx-auto mb-4">
              <AlertCircle size={28} className="text-red-500" />
            </div>
            <h3 className="text-xl font-bold text-gray-900 dark:text-white mb-2 text-center">عذراً، لا يمكن إتمام الطلب</h3>
            <p className="text-gray-600 dark:text-gray-300 mb-6 text-center leading-relaxed">
              {balanceErrorMessage}
            </p>
            <button
              onClick={() => setShowBalanceError(false)}
              className="w-full px-4 py-3 bg-gray-100 hover:bg-gray-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-gray-900 dark:text-white font-bold rounded-xl transition"
            >
              حسناً، فهمت
            </button>
          </div>
        </div>
      )}

      <LeaveArchiveList kind={formData.leaveType === 'sick' || formData.leaveType === 'long_sick' ? 'sick' : 'regular'} />
    </div>
  );
};

export default LeaveRequestForm;

