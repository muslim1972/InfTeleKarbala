import { supabase } from './supabase';
import { getOrFetchStaticCache } from '../utils/staticDataCache';
import { temporaryWorkHoursService } from '../features/attendance/services/temporaryWorkHoursService';
import {
  resolveEffectiveDutyWindows,
  extractGeneralShiftTemplates,
  reportLeaveLimits,
  parseTimeToMinutes,
  minutesToHHMM
} from '../features/attendance/utils/shiftScheduleUtils';
import { isEmployeeDetached } from '../utils/employeeStatusHelpers';

/** تنسيق مدة التأخير/المغادرة بصيغة عربية موحدة */
function formatLiveDurationAr(totalMins: number): string {
  const mins = Math.max(0, Math.round(totalMins));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m > 0) return `${h} ساعة و ${m} دقيقة`;
  if (h > 0) return `${h} ساعة و 0 دقيقة`;
  return `${m} دقيقة`;
}

/** استخراج دقائق اليوم بتوقيت بغداد (0..1439) وتاريخ بغداد من ISO */
function getBaghdadClockParts(iso?: string | null): { dateStr: string; mins: number } | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const bd = new Date(d.getTime() + 3 * 3600 * 1000);
  const y = bd.getUTCFullYear();
  const m = String(bd.getUTCMonth() + 1).padStart(2, '0');
  const day = String(bd.getUTCDate()).padStart(2, '0');
  return {
    dateStr: `${y}-${m}-${day}`,
    mins: bd.getUTCHours() * 60 + bd.getUTCMinutes()
  };
}

// ─── توقيت بغداد المعتمد (UTC+3 ثابت بلا توقيت صيفي) ───
// كل منطق «أي يوم نحن فيه» في البصمة يجب أن يمر عبر هذه المساعدات
// ولا يستخدم toISOString مباشرة لأنها تعيد تاريخ UTC (يتأخر 3 ساعات عن بغداد).
export const BAGHDAD_TZ = 'Asia/Baghdad';

/** تاريخ اليوم بتوقيت بغداد بصيغة YYYY-MM-DD */
export function baghdadDateStr(d: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: BAGHDAD_TZ }).format(d);
}

/** نافذة يوم بغداد كاملة (00:00:00.000 — 23:59:59.999) محولة إلى ISO/UTC للاستعلام */
export function baghdadDayRange(dateStr: string): { startIso: string; endIso: string } {
  // بغداد بدون توقيت صيفي، لذا الإزاحة +03:00 ثابتة وآمنة
  const start = new Date(`${dateStr}T00:00:00.000+03:00`);
  const end = new Date(`${dateStr}T23:59:59.999+03:00`);
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

/** اسم اليوم بالعربية لتاريخ معين (dateStr بصيغة YYYY-MM-DD) */
export function arabicDayNameForDate(dateStr: string): string {
  const dayNamesArabic = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const d = new Date(`${dateStr}T00:00:00+03:00`);
  return dayNamesArabic[d.getDay()];
}

export type LiveEmployeeStatus =
  | 'working'
  | 'on_break'
  | 'checked_out'
  | 'missing_checkout'
  | 'late'
  | 'on_leave'
  | 'on_duty'
  | 'on_rest'
  | 'upcoming_shift'
  | 'absent';

export interface ScheduledEmployeeLiveInfo {
  id: string;
  fullName: string;
  jobNumber?: string;
  departmentId?: string;
  departmentName: string;
  shiftLabel: string;
  shiftType: 'morning' | 'shift';
  expectedStart: string;
  expectedEnd: string;
  checkIn?: string | null;
  checkOut?: string | null;
  timeLeaveOut?: string | null;
  timeLeaveReturn?: string | null;
  isDevicePending?: boolean;
  workedMinutes: number;
  liveStatus: LiveEmployeeStatus;
  liveStatusLabel: string;
  leaveInfo?: {
    id: string;
    leaveType: string;
    subtype?: string | null;
    destination?: string | null;
    reason?: string | null;
  } | null;
  notes?: string;
}

export interface DailyAttendanceStats {
  absentCount: number;
  totalScheduled: number;
  dayTypeLabel: string;
  isHolidayOrWeekend: boolean;
  holidayName?: string | null;
  scheduledEmployees: Array<{
    id: string;
    fullName: string;
    jobNumber?: string;
    shiftLabel: string;
    departmentId?: string;
  }>;
  // Extended rich fields
  allEmployees: ScheduledEmployeeLiveInfo[];
  totalPresent: number;
  activeNow: number;
  onBreak: number;
  completedDuty: number;
  missingCheckout: number;
  lateCount: number;
  onLeaveCount: number;
  onDutyCount: number;
  onRestCount: number;
  upcomingShiftCount: number;
  coveragePercent: number;
  departments: Array<{ id: string; name: string }>;
  dayPhase: 'morning_arrival' | 'core_hours' | 'afternoon_checkout' | 'evening_shift' | 'night_shift';
  dayPhaseLabel: string;
}

export async function fetchDailyAttendanceStats(dateStr: string, gov: string): Promise<DailyAttendanceStats> {
  const dayOfWeek = new Date(`${dateStr}T00:00:00+03:00`).getDay();
  const dayNamesEng = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const dayNamesArabic = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const todayEng = dayNamesEng[dayOfWeek];
  const todayAr = dayNamesArabic[dayOfWeek];

  const startIso = new Date(`${dateStr}T00:00:00.000+03:00`).toISOString();
  const endIso = new Date(`${dateStr}T23:59:59.999+03:00`).toISOString();

  // 1. Fetch active profiles for governorate (شمول الموظفين والمشرفين مع استبعاد حساب خدمة الكيوسك فقط)
  let profilesQuery = supabase
    .from('profiles')
    .select('id, full_name, job_number, work_schedule_id, governorate, department_id, is_retired, retirement_date, administrative_status, admin_status_detachment_date, admin_status_history')
    .in('role', ['user', 'admin']);

  if (gov && gov !== 'all') {
    profilesQuery = profilesQuery.eq('governorate', gov);
  }

  const [
    profilesRes,
    recordsRes,
    leavesRes,
    departmentsRes,
    workSchedulesRes,
    scheduleDaysRes,
    exemptionsRes,
    compensatoryRes,
    settingsRes,
    holidaysRes,
    effectiveHours
  ] = await Promise.all([
    profilesQuery,
    supabase
      .from('attendance_records')
      .select('id, employee_id, check_in, check_out, time_leave_out, time_leave_return, status, notes, is_device_pending, created_at')
      .gte('created_at', startIso)
      .lte('created_at', endIso),
    supabase
      .from('leave_requests')
      .select('id, user_id, leave_type, time_off_subtype, time_duration_minutes, leave_start_time, leave_end_time, destination, notes, start_date, end_date, status')
      .eq('status', 'approved')
      .lte('start_date', dateStr)
      .gte('end_date', dateStr),
    getOrFetchStaticCache('att:departments:id_name', 10 * 60 * 1000, async () =>
      supabase.from('departments').select('id, name')
    ),
    getOrFetchStaticCache('att:work_schedules:id_type_name', 10 * 60 * 1000, async () =>
      supabase.from('work_schedules').select('id, type, name, is_default, grace_period_minutes, employee_id')
    ),
    supabase
      .from('work_schedule_days')
      .select('schedule_id, day_of_week, is_rest_day, is_morning, is_evening, is_night, start_time, end_time')
      .eq('day_of_week', dayOfWeek),
    supabase
      .from('employee_weekly_exemptions')
      .select('employee_id, day_of_week, order_number, valid_until')
      .eq('day_of_week', dayOfWeek)
      .or(`valid_until.is.null,valid_until.gte.${dateStr}`),
    supabase
      .from('compensatory_days')
      .select('employee_id, compensated_work_date, reason')
      .eq('status', 'approved')
      .eq('compensatory_date', dateStr),
    getOrFetchStaticCache('att:attendance_settings:weekend_days', 10 * 60 * 1000, async () =>
      supabase.from('attendance_settings').select('weekend_days').limit(1).single()
    ),
    supabase
      .from('official_holidays')
      .select('name, start_date, end_date')
      .lte('start_date', dateStr)
      .gte('end_date', dateStr),
    temporaryWorkHoursService.getEffectiveWorkHoursForDate(dateStr, gov === 'all' ? 'karbala' : gov)
  ]);

  const scheduleDaysMap = new Map<string, any>();
  (scheduleDaysRes.data || []).forEach((sd: any) => {
    scheduleDaysMap.set(sd.schedule_id, sd);
  });

  const schedulesWithToday = (workSchedulesRes.data || []).map((ws: any) => {
    const todayDay = scheduleDaysMap.get(ws.id);
    return { ...ws, days: todayDay ? [todayDay] : [] };
  });
  const generalTemplates = extractGeneralShiftTemplates(schedulesWithToday);
  const dutyWindows = resolveEffectiveDutyWindows(effectiveHours, generalTemplates);
  const todayBaghdadStr = baghdadDateStr();
  const isTodayDate = dateStr === todayBaghdadStr;
  const isPastDate = dateStr < todayBaghdadStr;

  const workScheduleMetaMap = new Map<string, { type: string; name: string; grace_period_minutes?: number | null; is_default?: boolean }>();
  (workSchedulesRes.data || []).forEach((ws: any) => {
    workScheduleMetaMap.set(ws.id, {
      type: ws.type || 'fixed',
      name: ws.name || '',
      grace_period_minutes: ws.grace_period_minutes,
      is_default: ws.is_default
    });
  });

  const exemptionsSet = new Set<string>();
  (exemptionsRes.data || []).forEach((ex: any) => {
    if (ex.employee_id) exemptionsSet.add(ex.employee_id);
  });

  const compensatoryMap = new Map<string, { compensated_work_date?: string; reason?: string }>();
  (compensatoryRes.data || []).forEach((c: any) => {
    if (c.employee_id) compensatoryMap.set(c.employee_id, c);
  });

  const allProfiles = (profilesRes.data || []).filter((p: any) => {
    if (p.is_retired && (!p.retirement_date || dateStr >= p.retirement_date)) return false;
    if (isEmployeeDetached(p, dateStr)) return false;
    return true;
  });
  const weekendDays = settingsRes.data?.weekend_days || ['Friday', 'Saturday'];
  const isWeekend = weekendDays.includes(todayEng);
  const matchedHoliday = (holidaysRes.data && holidaysRes.data.length > 0) ? holidaysRes.data[0] : null;
  const isHolidayOrWeekend = isWeekend || !!matchedHoliday;

  let dayTypeLabel = `دوام رسمي اعتيادي (${todayAr})`;
  if (matchedHoliday) {
    dayTypeLabel = `عطلة رسمية: ${matchedHoliday.name}`;
  } else if (isWeekend) {
    dayTypeLabel = `عطلة نهاية الأسبوع (${todayAr})`;
  }

  const deptMap = new Map<string, string>();
  const departmentsList: Array<{ id: string; name: string }> = [];
  (departmentsRes.data || []).forEach((d: any) => {
    deptMap.set(d.id, d.name);
    departmentsList.push({ id: d.id, name: d.name });
  });

  const scheduledEmployees: Array<{
    id: string;
    fullName: string;
    jobNumber?: string;
    shiftLabel: string;
    departmentId?: string;
    isScheduledRest?: boolean;
    restReasonLabel?: string;
    specialStart?: string;
    specialEnd?: string;
    isSpecial?: boolean;
    isRoster?: boolean;
    isFixedRosterTemplate?: boolean;
  }> = [];

  for (const p of allProfiles) {
    const schedId = p.work_schedule_id;
    const schedMeta = schedId ? workScheduleMetaMap.get(schedId) : null;
    const isRoster = schedMeta?.type === 'roster';
    const isSpecial = schedMeta?.type === 'special' || Boolean(schedMeta?.name?.includes('دوام خاص'));
    const daySched = schedId ? scheduleDaysMap.get(schedId) : null;

    if (isHolidayOrWeekend) {
      if (isRoster && daySched && !daySched.is_rest_day) {
        const hasShift = daySched.is_morning || daySched.is_evening || daySched.is_night;
        if (hasShift) {
          let shiftLabel = 'مناوبة';
          if (daySched.is_morning && daySched.is_evening && daySched.is_night) shiftLabel = 'نوبة كاملة 24 س';
          else if (daySched.is_morning && daySched.is_evening) shiftLabel = 'صباحي + مسائي';
          else if (daySched.is_evening && daySched.is_night) shiftLabel = 'مسائي + خفر';
          else if (daySched.is_morning && daySched.is_night) shiftLabel = 'صباحي + خفر';
          else if (daySched.is_morning) shiftLabel = 'صباحي';
          else if (daySched.is_evening) shiftLabel = 'مسائي';
          else if (daySched.is_night) shiftLabel = 'خفر / ليلي';

          scheduledEmployees.push({
            id: p.id,
            fullName: p.full_name || 'موظف',
            jobNumber: p.job_number,
            shiftLabel,
            departmentId: p.department_id,
            isRoster: true
          });
        }
      }
    } else {
      const rosterNoShift = isRoster && (!daySched || daySched.is_rest_day || (!daySched.is_morning && !daySched.is_evening && !daySched.is_night));
      if (rosterNoShift) {
        // المناوب في يوم استراحته الأسبوعية يظهر في الموقف ضمن «بعذر» (استراحة مناوب) ولا يُخفى أو يُسقط من الإحصائية!
        scheduledEmployees.push({
          id: p.id,
          fullName: p.full_name || 'موظف',
          jobNumber: p.job_number,
          shiftLabel: 'استراحة مناوب',
          departmentId: p.department_id,
          isScheduledRest: true,
          restReasonLabel: 'استراحة مناوب (مجدولة)',
          isRoster: true
        });
        continue;
      }

      if (daySched && daySched.is_rest_day) {
        scheduledEmployees.push({
          id: p.id,
          fullName: p.full_name || 'موظف',
          jobNumber: p.job_number,
          shiftLabel: isSpecial ? 'استراحة (دوام خاص)' : 'استراحة',
          departmentId: p.department_id,
          isScheduledRest: true,
          restReasonLabel: isSpecial ? 'استراحة دوام خاص' : 'استراحة أسبوعية',
          isRoster: false
        });
        continue;
      }

      let shiftLabel = isSpecial ? 'دوام خاص' : 'دوام صباحي';
      if (isRoster && daySched) {
        if (daySched.is_morning && daySched.is_evening && daySched.is_night) shiftLabel = 'نوبة كاملة 24 س';
        else if (daySched.is_morning && daySched.is_evening) shiftLabel = 'صباحي + مسائي';
        else if (daySched.is_evening && daySched.is_night) shiftLabel = 'مسائي + خفر';
        else if (daySched.is_morning && daySched.is_night) shiftLabel = 'صباحي + خفر';
        else if (daySched.is_morning) shiftLabel = 'صباحي';
        else if (daySched.is_evening) shiftLabel = 'مسائي';
        else if (daySched.is_night) shiftLabel = 'خفر / ليلي';
      }
      scheduledEmployees.push({
        id: p.id,
        fullName: p.full_name || 'موظف',
        jobNumber: p.job_number,
        shiftLabel,
        departmentId: p.department_id,
        specialStart: isSpecial ? daySched?.start_time?.substring(0, 5) : undefined,
        specialEnd: isSpecial ? daySched?.end_time?.substring(0, 5) : undefined,
        isSpecial,
        isRoster,
        isFixedRosterTemplate: !isRoster && !isSpecial && Boolean(schedMeta && !schedMeta.is_default && (schedMeta.name?.includes('مناوب') || schedMeta.grace_period_minutes === 0))
      });
    }
  }

  // Baghdad current time calculations
  const baghdadNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Baghdad' }));
  const currentHour = baghdadNow.getHours();
  const currentMinute = baghdadNow.getMinutes();
  const currentTotalMins = currentHour * 60 + currentMinute;

  let dayPhase: 'morning_arrival' | 'core_hours' | 'afternoon_checkout' | 'evening_shift' | 'night_shift' = 'core_hours';
  let dayPhaseLabel = 'ساعات العمل الرئيسية';

  if (currentTotalMins >= dutyWindows.morningEarlyPunchMinMinutes && currentTotalMins < dutyWindows.morningStartMinutes + 60) {
    dayPhase = 'morning_arrival';
    dayPhaseLabel = 'فترة التوافد وتسجيل الدخول الصباحي';
  } else if (currentTotalMins >= dutyWindows.morningStartMinutes + 60 && currentTotalMins < dutyWindows.morningEarlyLeaveLimitMinutes) {
    dayPhase = 'core_hours';
    dayPhaseLabel = 'ساعات العمل الرئيسية واستقرار الدوام';
  } else if (currentTotalMins >= dutyWindows.morningEarlyLeaveLimitMinutes && currentTotalMins < dutyWindows.morningEndMinutes + 30) {
    dayPhase = 'afternoon_checkout';
    dayPhaseLabel = 'فترة الانصراف الصباحي واستلام المناوبة';
  } else if (currentTotalMins >= dutyWindows.morningEndMinutes + 30 && currentTotalMins < dutyWindows.nightStartMinutes) {
    dayPhase = 'evening_shift';
    dayPhaseLabel = 'فترة المناوبة المسائية (انتهاء الدوام الصباحي)';
  } else {
    dayPhase = 'night_shift';
    dayPhaseLabel = 'فترة الخفر والمناوبة الليلية';
  }

  const recordsMap = new Map<string, any>();
  (recordsRes.data || []).forEach((r: any) => {
    recordsMap.set(r.employee_id, r);
  });

  const leavesMap = new Map<string, any>();
  const leavesByUser = new Map<string, any[]>();
  (leavesRes.data || []).forEach((l: any) => {
    if (!leavesMap.has(l.user_id) || (l.leave_type !== 'time_off' && leavesMap.get(l.user_id)?.leave_type === 'time_off')) {
      leavesMap.set(l.user_id, l);
    }
    const arr = leavesByUser.get(l.user_id) || [];
    arr.push(l);
    leavesByUser.set(l.user_id, arr);
  });

  const allEmployees: ScheduledEmployeeLiveInfo[] = [];

  let totalPresent = 0;
  let activeNow = 0;
  let onBreak = 0;
  let completedDuty = 0;
  let missingCheckout = 0;
  let lateCount = 0;
  let onLeaveCount = 0;
  let onDutyCount = 0;
  let onRestCount = 0;
  let absentCount = 0;
  let upcomingShiftCount = 0;

  for (const emp of scheduledEmployees) {
    const rec = recordsMap.get(emp.id);
    const leave = leavesMap.get(emp.id);
    const empLeaves = leavesByUser.get(emp.id) || [];
    const empTimeLeaves = empLeaves.filter((l: any) => l.leave_type === 'time_off' || l.leave_type === 'time_leave');
    const empDuty = empLeaves.find((l: any) => l.leave_type === 'duty' || l.leave_type === 'dispatch') || null;
    const isShiftEndDuty = Boolean(empDuty && empDuty.leave_type === 'duty' && empDuty.time_off_subtype !== 'mid_shift');
    const isMidShiftTimeLeave = empTimeLeaves.some((l: any) => !l.time_off_subtype || l.time_off_subtype === 'mid_shift');
    const isDispatchDay = Boolean(empDuty && empDuty.leave_type === 'dispatch');
    const hasExemption = exemptionsSet.has(emp.id);
    const compDay = compensatoryMap.get(emp.id);
    const deptName = deptMap.get(emp.departmentId || '') || 'بدون قسم';

    let liveStatus: LiveEmployeeStatus = 'absent';
    let liveStatusLabel = 'غائب غير مبرر';
    let workedMinutes = 0;

    let expStart = emp.specialStart || ((emp.isRoster || emp.isFixedRosterTemplate) ? dutyWindows.rosterMorningStart : dutyWindows.morningStart);
    let expEnd = emp.specialEnd || ((emp.isRoster || emp.isFixedRosterTemplate) ? dutyWindows.rosterMorningEnd : dutyWindows.morningEnd);
    let earlyLeaveEndStr = emp.specialEnd || ((emp.isRoster || emp.isFixedRosterTemplate) ? dutyWindows.rosterMorningEnd : minutesToHHMM(dutyWindows.morningEarlyLeaveLimitMinutes));
    let graceMins = (emp.isSpecial || emp.isRoster || emp.isFixedRosterTemplate) ? 0 : (generalTemplates.fixedMorningGrace ?? 30);

    let startMin = parseTimeToMinutes(expStart, dutyWindows.morningStartMinutes);
    let cutoffMin = parseTimeToMinutes(expEnd, dutyWindows.morningEndMinutes) + 30;
    let isOvernightShift = false;
    let latePrefix = 'تأخير صباحي';

    if (emp.shiftLabel === 'مسائي') {
      expStart = dutyWindows.eveningStart;
      expEnd = dutyWindows.eveningEnd;
      earlyLeaveEndStr = dutyWindows.eveningEnd;
      graceMins = 0;
      startMin = dutyWindows.eveningStartMinutes;
      cutoffMin = dutyWindows.eveningEndMinutes + 30;
      latePrefix = 'تأخير مسائي';
    } else if (emp.shiftLabel === 'خفر / ليلي') {
      expStart = dutyWindows.nightStart;
      expEnd = dutyWindows.nightEnd;
      earlyLeaveEndStr = dutyWindows.nightEnd;
      graceMins = 0;
      startMin = dutyWindows.nightStartMinutes;
      cutoffMin = dutyWindows.nightEndMinutes + 30;
      isOvernightShift = true;
      latePrefix = 'تأخير خفر';
    } else if (emp.shiftLabel === 'نوبة كاملة 24 س') {
      expStart = dutyWindows.rosterMorningStart;
      expEnd = dutyWindows.nightEnd;
      earlyLeaveEndStr = dutyWindows.nightEnd;
      graceMins = 0;
      startMin = dutyWindows.rosterMorningStartMinutes;
      cutoffMin = dutyWindows.nightEndMinutes + 30;
      isOvernightShift = true;
      latePrefix = 'تأخير صباحي';
    } else if (emp.shiftLabel === 'صباحي + مسائي') {
      expStart = dutyWindows.rosterMorningStart;
      expEnd = dutyWindows.eveningEnd;
      earlyLeaveEndStr = dutyWindows.eveningEnd;
      graceMins = 0;
      startMin = dutyWindows.rosterMorningStartMinutes;
      cutoffMin = dutyWindows.eveningEndMinutes + 30;
      latePrefix = 'تأخير صباحي';
    } else if (emp.shiftLabel === 'مسائي + خفر') {
      expStart = dutyWindows.eveningStart;
      expEnd = dutyWindows.nightEnd;
      earlyLeaveEndStr = dutyWindows.nightEnd;
      graceMins = 0;
      startMin = dutyWindows.eveningStartMinutes;
      cutoffMin = dutyWindows.nightEndMinutes + 30;
      isOvernightShift = true;
      latePrefix = 'تأخير مسائي';
    } else if (emp.shiftLabel === 'صباحي + خفر') {
      expStart = dutyWindows.rosterMorningStart;
      expEnd = dutyWindows.nightEnd;
      earlyLeaveEndStr = dutyWindows.nightEnd;
      graceMins = 0;
      startMin = dutyWindows.rosterMorningStartMinutes;
      cutoffMin = dutyWindows.nightEndMinutes + 30;
      isOvernightShift = true;
      latePrefix = 'تأخير صباحي';
    }

    let dynamicNotes: string | undefined = undefined;

    if (rec) {
      totalPresent++;

      const inParts = getBaghdadClockParts(rec.check_in);
      const outParts = getBaghdadClockParts(rec.check_out);
      const isVirtualOut = Boolean(rec.check_out_is_virtual || rec.notes?.includes('افتراضي'));
      const isNightConnectedMorning = Boolean(emp.isRoster && inParts && inParts.mins <= 30 && emp.shiftLabel === 'صباحي');

      if (rec.check_in) {
        const inDate = new Date(rec.check_in);
        const outDate = rec.check_out ? new Date(rec.check_out) : (isTodayDate ? baghdadNow : inDate);
        let mins = Math.max(0, Math.floor((outDate.getTime() - inDate.getTime()) / 60000));
        // D222: لا تُخصم فترات الخروج الوسطية إلا عند وجود إجازة زمنية وسطية معتمدة
        if (isMidShiftTimeLeave && rec.time_leave_out && rec.time_leave_return) {
          const lOut = new Date(rec.time_leave_out);
          const lRet = new Date(rec.time_leave_return);
          mins = Math.max(0, mins - Math.floor((lRet.getTime() - lOut.getTime()) / 60000));
        }
        workedMinutes = mins;
      }

      // ─── الحساب الديناميكي الحتمي للتأخير والمغادرة المبكرة من الجدول الفعلي ───
      const limits = reportLeaveLimits(expStart, earlyLeaveEndStr, graceMins, empTimeLeaves);
      let computedLateMins = 0;
      let computedEarlyMins = 0;

      if (!emp.isScheduledRest && !hasExemption && !compDay && !isDispatchDay && !isNightConnectedMorning) {
        if (inParts) {
          const rawLate = inParts.mins - limits.arrival;
          if (rawLate > 0) computedLateMins = rawLate;
        }
        if (outParts && !isVirtualOut && !isShiftEndDuty) {
          const sameDayOut = !inParts || outParts.dateStr === inParts.dateStr;
          if (!(isOvernightShift && sameDayOut)) {
            const rawEarly = limits.departure - outParts.mins;
            if (rawEarly > 0) computedEarlyMins = rawEarly;
          }
        }
      }

      if (computedLateMins > 0) lateCount++;

      const noteParts: string[] = [];
      if (emp.isScheduledRest && !rec.check_in && rec.check_out) {
        noteParts.push(`استكمال خفارة (حتى ${dutyWindows.nightEnd})`);
      } else if (isNightConnectedMorning) {
        noteParts.push(`استكمال خفارة متصل بصباحي (حتى ${dutyWindows.rosterMorningEnd})`);
      } else {
        if (computedLateMins > 0) {
          noteParts.push(`${latePrefix} (${formatLiveDurationAr(computedLateMins)})`);
        }
        if (computedEarlyMins > 0) {
          noteParts.push(`مغادرة مبكرة (${formatLiveDurationAr(computedEarlyMins)})`);
        }
        if (empDuty) {
          const dLabel = empDuty.leave_type === 'dispatch' ? 'إيفاد رسمي' : 'واجب رسمي';
          noteParts.push(empDuty.destination ? `${dLabel} (${empDuty.destination})` : dLabel);
        }
        if (empTimeLeaves.length > 0) {
          const totalToMins = empTimeLeaves.reduce((s: number, l: any) => s + (l.time_duration_minutes || 0), 0);
          if (totalToMins > 0) noteParts.push(`إجازة زمنية (${totalToMins} دقيقة)`);
        }
      }

      if (rec.check_out || isShiftEndDuty) {
        liveStatus = 'checked_out';
        liveStatusLabel = emp.isScheduledRest ? 'دوام في استراحة (انصرف)' : 'دوام مكتمل';
        completedDuty++;
        dynamicNotes = noteParts.length > 0 ? noteParts.join(' | ') : 'دوام مكتمل';
      } else if (isMidShiftTimeLeave && rec.time_leave_out && !rec.time_leave_return && isTodayDate) {
        liveStatus = 'on_break';
        liveStatusLabel = 'في استراحة / زمنية';
        onBreak++;
        activeNow++;
        dynamicNotes = noteParts.length > 0 ? noteParts.join(' | ') : 'في إجازة زمنية';
      } else {
        const isPastShiftEnd = isPastDate
          ? true
          : (emp.shiftLabel === 'مسائي')
            ? (currentTotalMins >= cutoffMin)
            : isOvernightShift
              ? false
              : (currentTotalMins >= cutoffMin);

        if (isPastShiftEnd) {
          liveStatus = 'missing_checkout';
          liveStatusLabel = 'معلق (لم يسجل انصراف)';
          missingCheckout++;
          noteParts.push('انتهت ساعات الدوام الرسمي دون تسجيل بصمة انصراف');
          dynamicNotes = noteParts.join(' | ');
        } else if (computedLateMins > 0) {
          liveStatus = 'late';
          liveStatusLabel = 'متأخر (على رأس العمل)';
          activeNow++;
          dynamicNotes = noteParts.join(' | ');
        } else {
          liveStatus = 'working';
          liveStatusLabel = 'على رأس العمل الآن';
          activeNow++;
          dynamicNotes = noteParts.length > 0 ? noteParts.join(' | ') : 'منتظم';
        }
      }
    } else if (leave) {
      if (leave.leave_type === 'duty' || leave.leave_type === 'dispatch') {
        liveStatus = 'on_duty';
        liveStatusLabel = leave.leave_type === 'dispatch' ? 'إيفاد رسمي' : 'واجب رسمي';
        onDutyCount++;
      } else {
        liveStatus = 'on_leave';
        const typeLabels: Record<string, string> = {
          regular: 'إجازة اعتيادية',
          long_regular: 'إجازة خمس سنوات',
          sick: 'إجازة مرضية',
          long_sick: 'مرضية طويلة',
          time_off: 'إجازة زمنية'
        };
        liveStatusLabel = typeLabels[leave.leave_type] || 'مجاز رسمياً';
        onLeaveCount++;
      }
    } else if (compDay) {
      liveStatus = 'on_rest';
      liveStatusLabel = compDay.compensated_work_date
        ? `تعويضية عن يوم ${compDay.compensated_work_date}`
        : 'تعويضية معتمدة';
      onRestCount++;
    } else if (hasExemption) {
      liveStatus = 'on_rest';
      liveStatusLabel = 'تفرغ رسمي معتمد';
      onRestCount++;
    } else if (emp.isScheduledRest) {
      liveStatus = 'on_rest';
      liveStatusLabel = emp.restReasonLabel || 'استراحة مناوب';
      onRestCount++;
    } else {
      // «بانتظار بدء المناوبة» تُطبق حصراً لليوم الحالي (isTodayDate)؛ الأيام السابقة الأرشيفية تُحسم غياباً مباشرة!
      const isBeforeShift = isTodayDate && (currentTotalMins < startMin);
      if (isBeforeShift) {
        liveStatus = 'upcoming_shift';
        liveStatusLabel = `بانتظار بدء المناوبة (${expStart})`;
        upcomingShiftCount++;
      } else {
        liveStatus = 'absent';
        liveStatusLabel = 'غائب غير مبرر';
        absentCount++;
      }
    }

    allEmployees.push({
      id: emp.id,
      fullName: emp.fullName,
      jobNumber: emp.jobNumber,
      departmentId: emp.departmentId,
      departmentName: deptName,
      shiftLabel: emp.shiftLabel,
      shiftType: emp.shiftLabel.includes('صباحي') ? 'morning' : 'shift',
      expectedStart: expStart,
      expectedEnd: expEnd,
      checkIn: rec?.check_in || null,
      checkOut: rec?.check_out || null,
      timeLeaveOut: rec?.time_leave_out || null,
      timeLeaveReturn: rec?.time_leave_return || null,
      isDevicePending: rec?.is_device_pending || rec?.notes?.includes('جهاز غير معتمد'),
      workedMinutes,
      liveStatus,
      liveStatusLabel,
      leaveInfo: leave ? {
        id: leave.id,
        leaveType: leave.leave_type,
        subtype: leave.time_off_subtype,
        destination: leave.destination,
        reason: leave.notes
      } : null,
      notes: dynamicNotes
    });
  }

  const coveredCount = totalPresent + onLeaveCount + onDutyCount + onRestCount;
  const coveragePercent = Math.round((coveredCount / (scheduledEmployees.length || 1)) * 100);

  return {
    absentCount,
    totalScheduled: scheduledEmployees.length,
    dayTypeLabel,
    isHolidayOrWeekend,
    holidayName: matchedHoliday?.name,
    scheduledEmployees,
    allEmployees,
    totalPresent,
    activeNow,
    onBreak,
    completedDuty,
    missingCheckout,
    lateCount,
    onLeaveCount,
    onDutyCount,
    onRestCount,
    upcomingShiftCount,
    coveragePercent,
    departments: departmentsList,
    dayPhase,
    dayPhaseLabel
  };
}

export async function fetchTrueAbsentCount(dateStr: string, gov: string): Promise<number> {
  const stats = await fetchDailyAttendanceStats(dateStr, gov);
  return stats.absentCount;
}

/** فحص خفيف لنوع اليوم (عطلة نهاية أسبوع/رسمية) — مع كاش محلي 60 دقيقة لمنع ضرب DB في كل بصمة (OPS-05) */
export async function fetchDayType(dateStr: string): Promise<{ isHolidayOrWeekend: boolean; dayTypeLabel: string }> {
  return getOrFetchStaticCache(`day_type_${dateStr}`, 60 * 60 * 1000, async () => {
    const dayOfWeek = new Date(`${dateStr}T00:00:00+03:00`).getDay();
    const dayNamesEng = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const dayNamesArabic = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
    const [settingsRes, holidaysRes] = await Promise.all([
      getOrFetchStaticCache('att:attendance_settings:weekend_days', 10 * 60 * 1000, async () =>
      supabase.from('attendance_settings').select('weekend_days').limit(1).single()
    ),
      supabase.from('official_holidays').select('name').lte('start_date', dateStr).gte('end_date', dateStr).limit(1),
    ]);
    const weekendDays: string[] = settingsRes.data?.weekend_days || ['Friday', 'Saturday'];
    const holiday = holidaysRes.data && holidaysRes.data.length > 0 ? holidaysRes.data[0] : null;
    const isWeekend = weekendDays.includes(dayNamesEng[dayOfWeek]);
    const dayTypeLabel = holiday ? `عطلة رسمية: ${holiday.name}` : isWeekend ? `عطلة نهاية الأسبوع (${dayNamesArabic[dayOfWeek]})` : `دوام رسمي اعتيادي (${dayNamesArabic[dayOfWeek]})`;
    return { isHolidayOrWeekend: isWeekend || !!holiday, dayTypeLabel };
  });
}
