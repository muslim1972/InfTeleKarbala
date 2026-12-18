import { differenceInMinutes, parseISO, isValid, format } from 'date-fns';
import type { AttendanceRecord } from '../types';
import type { ShiftType } from './shiftRules';
import { reportLeaveLimits, parseTimeToMinutes } from './shiftScheduleUtils';

export type LiveStatus = 'working' | 'on_break' | 'late' | 'checked_out' | 'absent' | 'not_checked_in';

// ─── وسم التعارض: بصمة مثبتة رغم إجازة معتمدة واعتمدها المشرف كساعات غير محتسبة ───

/** يُضاف إلى ملاحظات سجل البصمة عند اعتماد المشرف التعارض بزر «موافق» */
export const LEAVE_CONFLICT_NOTE_TAG = 'بصمة متعارضة مع طلب';

/** هل يحمل السجل وسم التعارض؟ ساعاته تُعرض غير محتسبة (0.00) حتى مراجعة الإدارة */
export function hasLeaveConflictNote(notes?: string | null): boolean {
  return !!notes && notes.includes(LEAVE_CONFLICT_NOTE_TAG);
}

/**
 * حساب دقائق العمل الفعلية مع خصم الإجازات الزمنية
 */
export function computeWorkedMinutes(
  record: AttendanceRecord,
  toTime?: Date,
  expectedCheckout?: string,
  shiftType: ShiftType = 'morning'
): number {
  // بصمة اعتمدها المشرف كـ«متعارضة مع طلب»: ساعات اليوم غير محتسبة ضمن ساعات العمل
  if (hasLeaveConflictNote(record.notes)) return 0;

  // يوم وثائقي فقط أو ناتج حتمي محسوب مسبقاً من محرك المناوبين (بما فيها إغلاق خفر الأمس بدون check_in)
  const audit = (record as any)._audit;
  if (typeof audit?.effectiveWorkedMins === 'number') return audit.effectiveWorkedMins;
  if (!record.check_in) return 0;
  if (audit?.allScheduledShiftsAbsent) return 0;
  if (audit?.isDocumentaryOnly && !record.check_out) return 0;
  
  const inTime = parseISO(record.check_in);
  let outTime = record.check_out ? parseISO(record.check_out) : (toTime || new Date());
  
  // في الأيام السابقة أو عند انتهاء اليوم بدون بصمة خروج
  if (!record.check_out) {
    const isToday = inTime.toDateString() === new Date().toDateString();
    if (!isToday) {
      const defaultOut = new Date(inTime);
      if (shiftType === 'shift') {
        defaultOut.setHours(23, 59, 0, 0);
      } else if (expectedCheckout) {
        const [hh, mm] = expectedCheckout.split(':').map(Number);
        defaultOut.setHours(hh, mm, 0, 0);
      } else {
        defaultOut.setHours(15, 0, 0, 0);
      }
      outTime = defaultOut;
    }
  }
  
  if (!isValid(inTime) || !isValid(outTime)) return 0;

  let totalMins = Math.max(0, differenceInMinutes(outTime, inTime));

  // خصم فترات الإجازة الزمنية الوسطية المعتمدة فقط:
  // في حال عدم وجود إجازة زمنية وسط الدوام (أو عند وجود واجب رسمي أو مناوبة)،
  // تُعد جميع البصمات بين الأولى والأخيرة إثبات حضور وتواجد فقط ولا تُخصم من ساعات العمل.
  const dayDuty = (record as any)._dayDuty;
  const isMidShiftDuty = Boolean(dayDuty && dayDuty.time_off_subtype === 'mid_shift');
  const approvedTimeLeaves: any[] = Array.isArray((record as any)._approvedTimeLeaves)
    ? (record as any)._approvedTimeLeaves
    : [];
  const hasMidShiftTimeLeave = approvedTimeLeaves.some(
    (l) =>
      (l?.leave_type === 'time_off' || l?.leave_type === 'time_leave' || !l?.leave_type) &&
      (!l?.time_off_subtype || l?.time_off_subtype === 'mid_shift')
  );
  if (shiftType !== 'shift' && !isMidShiftDuty && hasMidShiftTimeLeave) {
    // خصم فترات الإجازة الزمنية الأولى
    if (record.time_leave_out && record.time_leave_return) {
      const leaveOut = parseISO(record.time_leave_out);
      const leaveReturn = parseISO(record.time_leave_return);
      if (isValid(leaveOut) && isValid(leaveReturn)) {
        const leaveMins = Math.max(0, differenceInMinutes(leaveReturn, leaveOut));
        totalMins = Math.max(0, totalMins - leaveMins);
      }
    } else if (record.time_leave_out && !record.time_leave_return && !record.check_out) {
      const leaveOut = parseISO(record.time_leave_out);
      if (isValid(leaveOut)) {
        const leaveMins = Math.max(0, differenceInMinutes(toTime || new Date(), leaveOut));
        totalMins = Math.max(0, totalMins - leaveMins);
      }
    }

    // خصم فترات الإجازة الزمنية الثانية
    if (record.time_leave_out_2 && record.time_leave_return_2) {
      const leaveOut2 = parseISO(record.time_leave_out_2);
      const leaveReturn2 = parseISO(record.time_leave_return_2);
      if (isValid(leaveOut2) && isValid(leaveReturn2)) {
        const leaveMins2 = Math.max(0, differenceInMinutes(leaveReturn2, leaveOut2));
        totalMins = Math.max(0, totalMins - leaveMins2);
      }
    } else if (record.time_leave_out_2 && !record.time_leave_return_2 && !record.check_out) {
      const leaveOut2 = parseISO(record.time_leave_out_2);
      if (isValid(leaveOut2)) {
        const leaveMins2 = Math.max(0, differenceInMinutes(toTime || new Date(), leaveOut2));
        totalMins = Math.max(0, totalMins - leaveMins2);
      }
    }
  }

  return totalMins;
}

export function deriveLiveStatus(record: AttendanceRecord | null): LiveStatus {
  if (!record || !record.check_in) return 'not_checked_in';
  if (record.check_out) return 'checked_out';
  const approvedTimeLeaves: any[] = Array.isArray((record as any)._approvedTimeLeaves)
    ? (record as any)._approvedTimeLeaves
    : [];
  const hasMidShiftTimeLeave = approvedTimeLeaves.some(
    (l) => !l?.time_off_subtype || l?.time_off_subtype === 'mid_shift'
  );
  if (hasMidShiftTimeLeave && record.time_leave_out && !record.time_leave_return) return 'on_break';
  if (record.status === 'late') return 'late';
  return 'working';
}

export function formatDurationArabic(minutes: number): string {
  if (!minutes || minutes <= 0) return '0.00';
  const h = Math.floor(minutes / 60);
  const m = Math.floor(minutes % 60);
  return `${h}.${m.toString().padStart(2, '0')}`;
}

export function formatDurationDot(minutes: number): string {
  return formatDurationArabic(minutes);
}

// Compute if late based on schedule and shift type (wall-clock HH:MM to prevent second-truncation mismatch)
export function computeLateMinutes(
  checkIn: string | undefined, 
  scheduleStart: string | undefined, 
  gracePeriod?: number
): number {
  if (!checkIn || !scheduleStart) return 0;
  
  const checkInDate = parseISO(checkIn);
  if (!isValid(checkInDate)) return 0;

  const expectedStartMins = parseTimeToMinutes(scheduleStart, 8 * 60);
  const inClockMins = checkInDate.getHours() * 60 + checkInDate.getMinutes();

  let effectiveGrace = typeof gracePeriod === 'number' ? gracePeriod : 0;
  if (typeof gracePeriod !== 'number' && scheduleStart === '08:00') {
    effectiveGrace = 30;
  } else if (scheduleStart === '14:30' || scheduleStart === '20:00') {
    effectiveGrace = 0; // Strict handover time
  }

  const diff = inClockMins - expectedStartMins;
  if (diff > effectiveGrace) {
    return diff;
  }
  return 0;
}

export function computeDeficitMinutes(
  record: AttendanceRecord,
  scheduleStart: string | undefined,
  scheduleEnd: string | undefined,
  gracePeriod?: number,
  earlyLeaveEndOverride?: string
): number {
  const audit = (record as any)._audit;
  if (audit?.isDocumentaryOnly || audit?.isCompensatoryDay) return 0;
  if (audit?.isRosterAudit) {
    // للمناوبين يُحسب النقص بدقة من نتائج تدقيق نوافذ الشفتات (±2 ساعة) والخروج المبكر الفعلي (حتى مع check_in فارغ لإغلاق خفر الأمس)
    return (
      (audit.morningLateMins || 0) +
      (audit.eveningLateMins || 0) +
      (audit.nightLateMins || 0) +
      (audit.handoverEarlyMins || 0) +
      (audit.shiftEarlyOutMins || 0)
    );
  }
  if (audit?.allScheduledShiftsAbsent) return 0;
  if (!scheduleStart || !scheduleEnd || !record.check_in) return 0;
  
  if ((record as any)._approvedDispatch) return 0;
  const limits = reportLeaveLimits(scheduleStart,earlyLeaveEndOverride || scheduleEnd,
    gracePeriod ?? (scheduleStart==='08:00'?30:0),(record as any)._approvedTimeLeaves || []);
  let deficit = 0;
  
  const checkInDate = parseISO(record.check_in);
  if (isValid(checkInDate)) {
    const expectedStartMins = parseTimeToMinutes(scheduleStart, 8 * 60);
    const inClockMins = checkInDate.getHours() * 60 + checkInDate.getMinutes();
    const effectiveGrace = typeof gracePeriod === 'number'
      ? gracePeriod
      : (scheduleStart === '08:00' ? 30 : 0);

    const lateMins = inClockMins - expectedStartMins;
    if (lateMins > effectiveGrace) deficit += limits.arrival > expectedStartMins + effectiveGrace
      ? Math.max(0,inClockMins-limits.arrival) : lateMins;
  }

  const dayDuty = (record as any)._dayDuty;
  const isShiftEndDuty = Boolean(dayDuty && dayDuty.time_off_subtype !== 'mid_shift');

  if (!isShiftEndDuty && record.check_out && !record.check_out_is_virtual && !(record as any)._isMidnightVirtual) {
    const checkOutDate = parseISO(record.check_out);
    if (isValid(checkOutDate)) {
      let effectiveEnd = earlyLeaveEndOverride || scheduleEnd;
      if (!earlyLeaveEndOverride && scheduleEnd === '15:00' && scheduleStart === '08:00') {
        effectiveEnd = '14:30';
      }

      const startMins = parseTimeToMinutes(scheduleStart, 8 * 60);
      const endMins = parseTimeToMinutes(effectiveEnd, 14 * 60 + 30);
      const isOvernightShift = endMins < startMins;
      const sameDayCheckout = isValid(checkInDate) && format(checkOutDate, 'yyyy-MM-dd') === format(checkInDate, 'yyyy-MM-dd');

      if (!(isOvernightShift && sameDayCheckout)) {
        const outClockMins = checkOutDate.getHours() * 60 + checkOutDate.getMinutes();
        const earlyMins = Math.min(limits.departure,endMins) - outClockMins;
        if (earlyMins > 0) deficit += earlyMins;
      }
    }
  }
  
  return deficit;
}

/**
 * احتساب ساعات العمل الإضافية (Overtime)
 * للدوام الصباحي: الساعات بعد 15:00م تُحسب كساعات إضافية (ما لم تكن بصمة افتراضية)
 */
export function computeOvertimeMinutes(
  record: AttendanceRecord,
  _scheduleStart: string | undefined,
  scheduleEnd: string | undefined,
  shiftType: ShiftType = 'morning'
): number {
  if (record.overtime_minutes) return record.overtime_minutes;
  if (!record.check_in || !record.check_out) return 0;

  // يوم التعارض المعتمد: لا ساعات إضافية (كله غير محتسب حتى مراجعة الإدارة)
  if (hasLeaveConflictNote(record.notes)) return 0;
  
  // إذا كان الموظف مناوباً، ساعات العمل تسجل كساعات طبيعية
  if (shiftType === 'shift') {
    return 0;
  }

  // إذا كان خروج افتراضي مغلق عند 15:00، لا يوجد إضافي
  if (record.check_out_is_virtual || record.notes?.includes('خروج نهائي افتراضي')) {
    return 0;
  }

  const checkOutDate = parseISO(record.check_out);
  if (!isValid(checkOutDate)) return 0;

  const effectiveEnd = scheduleEnd || '15:00';
  const expectedEndStr = `${format(checkOutDate, 'yyyy-MM-dd')}T${effectiveEnd}`;
  const expectedEndDate = parseISO(expectedEndStr);
  
  if (isValid(expectedEndDate)) {
    const overtimeMins = differenceInMinutes(checkOutDate, expectedEndDate);
    if (overtimeMins > 0) return overtimeMins;
  }
  
  return 0;
}
