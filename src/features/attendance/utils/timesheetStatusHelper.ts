import { parseISO, isValid, differenceInMinutes, format } from 'date-fns';
import { reportLeaveLimits, parseTimeToMinutes } from './shiftScheduleUtils';
import { getBaghdadDateParts, type RosterAuditFlags } from './timesheetPunchProjector';
import { getDutyLabel } from '../services/leaveIntegrationService';
import { timeOffLabel, withAwaiting } from '../../leaveExecution';

export interface DayStatusResult {
  text: string;
  badgeClass: string;
  style: string; // للتصدير إلى PDF
}

export interface SmartNoteItem {
  text: string;
  type: 'info' | 'warning' | 'danger' | 'success';
}

function formatMinsAr(totalMins: number): string {
  const mins = Math.max(0, Math.round(totalMins));
  const h = Math.floor(mins / 60);
  const m = mins % 60;

  const formatHours = (hours: number) => {
    if (hours === 1) return 'ساعة';
    if (hours === 2) return 'ساعتان';
    if (hours >= 3 && hours <= 10) return `${hours} ساعات`;
    return `${hours} ساعة`;
  };

  const formatMinutes = (minutes: number) => {
    if (minutes >= 3 && minutes <= 10) return `${minutes} دقائق`;
    return `${minutes} دقيقة`;
  };

  if (h > 0 && m > 0) return `${formatHours(h)} و ${formatMinutes(m)}`;
  if (h > 0) return formatHours(h);
  return formatMinutes(m);
}

function isShiftExtensionRecord(rec: any): boolean {
  return Boolean(
    rec?.notes && (
      rec.notes.includes('انصراف خفارة ممتدة') ||
      rec.notes.includes('امتداد شفت ليلة الأمس') ||
      rec.notes.includes('خفارة ممتدة')
    )
  );
}

function isVirtualCheckoutRecord(rec: any): boolean {
  return Boolean(
    rec?.check_out_is_virtual ||
    rec?.notes?.includes('خروج نهائي افتراضي') ||
    rec?.notes?.includes('بصمة خروج افتراضية')
  );
}

export function computeWallClockNetLateMins(params: {
  rec: any;
  shiftInfo?: any;
  hasApprovedDayLeave: boolean;
  isMandatoryLeave: boolean;
  isRestOrHoliday: boolean;
}): number {
  const { rec, shiftInfo, hasApprovedDayLeave, isMandatoryLeave, isRestOrHoliday } = params;
  if (!rec?.check_in || rec._isEmpty || !shiftInfo?.expectedIn || isRestOrHoliday) return 0;
  if (isShiftExtensionRecord(rec)) return 0;
  if (hasApprovedDayLeave && !isMandatoryLeave && !shiftInfo.isRoster) return 0;

  try {
    const inDate = parseISO(rec.check_in);
    if (!isValid(inDate)) return 0;

    let expectedTimeStr: string = shiftInfo.expectedIn;
    if (hasApprovedDayLeave && !isMandatoryLeave && shiftInfo.isRoster) {
      if (shiftInfo.isEvening && shiftInfo.isNight) expectedTimeStr = '20:00';
      else if (shiftInfo.isMorning && shiftInfo.isEvening) expectedTimeStr = '14:30';
      else return 0;
    }

    const expectedInMins = parseTimeToMinutes(expectedTimeStr, 8 * 60);
    const inClockMins = inDate.getHours() * 60 + inDate.getMinutes();
    const grace = typeof shiftInfo.graceMinutes === 'number'
      ? shiftInfo.graceMinutes
      : (!shiftInfo.isRoster && expectedTimeStr === '08:00' ? 30 : 0);

    const netLate = inClockMins - (rec._approvedTimeLeaves
      ? reportLeaveLimits(expectedTimeStr,shiftInfo.earlyLeaveEnd || shiftInfo.expectedOut,grace,rec._approvedTimeLeaves).arrival
      : expectedInMins + grace);
    return netLate > 0 ? netLate : 0;
  } catch {
    return 0;
  }
}

function computeWallClockNetEarlyMins(params: {
  rec: any;
  currentDateObj: Date;
  shiftInfo?: any;
  isRestOrHoliday: boolean;
}): number {
  const { rec, currentDateObj, shiftInfo, isRestOrHoliday } = params;
  if (!rec?.check_out || rec._isEmpty || isRestOrHoliday || !shiftInfo) return 0;
  if (isVirtualCheckoutRecord(rec) || rec._isMidnightVirtual) return 0;

  try {
    const outDate = parseISO(rec.check_out);
    if (!isValid(outDate)) return 0;

    if (shiftInfo.isRoster && shiftInfo.isNight) {
      if (format(outDate, 'yyyy-MM-dd') === format(currentDateObj, 'yyyy-MM-dd')) return 0;
      const nightOutMins = parseTimeToMinutes(shiftInfo.expectedOut, 8 * 60);
      const outClockMins = outDate.getHours() * 60 + outDate.getMinutes();
      const early = nightOutMins - outClockMins;
      return early > 0 ? early : 0;
    }

    const effectiveEndStr: string | undefined =
      shiftInfo.earlyLeaveEnd ||
      (!shiftInfo.isRoster && shiftInfo.expectedOut?.startsWith('15:00') ? '14:30' : shiftInfo.expectedOut);

    if (!effectiveEndStr) return 0;

    const startMins = parseTimeToMinutes(shiftInfo.expectedIn, 8 * 60);
    const endMins = parseTimeToMinutes(effectiveEndStr, 14 * 60 + 30);
    const isOvernight = endMins < startMins;
    if (isOvernight && format(outDate, 'yyyy-MM-dd') === format(currentDateObj, 'yyyy-MM-dd')) return 0;

    const outClockMins = outDate.getHours() * 60 + outDate.getMinutes();
    const early = (rec._approvedTimeLeaves
      ? reportLeaveLimits(shiftInfo.expectedIn,effectiveEndStr,shiftInfo.graceMinutes ?? 0,rec._approvedTimeLeaves).departure
      : endMins) - outClockMins;
    return early > 0 ? early : 0;
  } catch {
    return 0;
  }
}

/**
 * تنقية الملاحظات المخزنة تاريخياً في قاعدة البيانات (rec.notes)
 */
function extractManualNotesOnly(rawNotes: string | undefined | null): string[] {
  if (!rawNotes || !rawNotes.trim()) return [];

  const LEGACY_AUTO_PATTERNS: RegExp[] = [
    /خروج نهائي افتراضي/i,
    /بصمة خروج افتراضية/i,
    /بصمة منتصف الليل افتراضية/i,
    /بصمة افتراضية لعدم وجود بصمة خروج/i,
    /دخول اولي افتراضي/i,
    /دخول أولي افتراضي/i,
    /عدد البصمات فردي/i,
    /لم يثبت الموظف بصمة الخروج/i,
    /اعتُمدت آخر بصمة/i,
    /اعتمدت آخر بصمة/i,
    /تأخير صباحي/i,
    /تأخير في الحضور/i,
    /تأخر في الحضور/i,
    /تأخر عن استلام الشفت/i,
    /تأخير عن استلام الشفت/i,
    /مغادرة مبكرة/i,
    /مغادرة غير مبررة/i,
    /مغادرتان غير مبررتان/i,
    /خروج مبكر/i,
    /إجازة اعتيادية إجبارية/i,
    /إجازة إجبارية/i,
    /إجازة زمنية/i,
    /تجاهل إجازة زمنية/i,
    /تثبيت بطلب الموظف/i,
    /طلب الموظف/i,
    /جهاز غير معتمد/i,
    /حضور مثبت للشفت/i,
    /استراحة مجدولة/i,
    /انصراف خفارة ممتدة/i,
    /انصراف خفارة الأمس/i,
    /تسليم الشفت صباحاً/i,
    /امتداد شفت ليلة الأمس/i,
    /استكمال خفارة/i,
    /دوام إضافي في يوم إجازة/i,
    /توجد بصمات إضافية/i,
    /هناك ساعات إضافية/i,
    /بانتظار مراجعة وقرار المشرف/i,
  ];

  const segments = rawNotes
    .split('|')
    .map((seg) => seg.trim())
    .filter(Boolean);

  const kept: string[] = [];
  for (const seg of segments) {
    if (LEGACY_AUTO_PATTERNS.some((rx) => rx.test(seg))) continue;
    const cleaned = seg.replace(/^\(|\)$/g, '').trim();
    if (cleaned.length > 2 && !kept.includes(cleaned)) {
      kept.push(cleaned);
    }
  }
  return kept;
}

/**
 * تحديد الحالة الدقيقة لليوم في تقرير البصمة (Timesheets — D172)
 */
export function getTimesheetDayStatus(params: {
  rec: any;
  dayType: string;
  currentDateObj: Date;
  shiftInfo?: any;
  deficitMins: number;
  dayLeave?: any;
  dayDuty?: any;
  timeLeaves?: any[];
}): DayStatusResult {
  const { rec, dayType, currentDateObj, shiftInfo, deficitMins, dayLeave } = params;
  const dayDuty = params.dayDuty || rec?._dayDuty || null;
  const isShiftEndDuty = Boolean(dayDuty && dayDuty.time_off_subtype !== 'mid_shift');
  const audit: RosterAuditFlags | undefined = rec?._audit;

  // 1. جهاز غير معتمد
  if (rec.is_device_pending) {
    return {
      text: 'معلق (جهاز جديد)',
      badgeClass: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300 border border-red-300 font-bold',
      style: 'color: #b91c1c; font-weight: bold;'
    };
  }

  // 1.25. يوم تعويضية معتمدة (للصباحي والمناوب — يعفي من البصمة دون تغيير الجدول)
  if (audit?.isCompensatoryDay) {
    const hasPunches = Boolean(rec.check_in || (Array.isArray(rec.raw_punches) && rec.raw_punches.length > 0));
    if (hasPunches && !rec._isEmpty) {
      return {
        text: 'دوام في تعويضية',
        badgeClass: 'bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-300 border border-teal-300 font-bold',
        style: 'color: #0f766e; font-weight: bold;'
      };
    }
    return {
      text: 'تعويضية',
      badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 border border-emerald-300 font-bold',
      style: 'color: #047857; font-weight: bold;'
    };
  }

  // 1.5. تفرغ أسبوعي رسمي معتمد
  if (shiftInfo?.hasExemption || rec.leaveLabel === 'تفرغ رسمي' || shiftInfo?.label === 'تفرغ') {
    if (rec.check_in && !rec._isEmpty) {
      return {
        text: 'دوام في يوم تفرغ',
        badgeClass: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300 border border-indigo-300 font-bold',
        style: 'color: #4338ca; font-weight: bold;'
      };
    }
    return {
      text: 'تفرغ رسمي',
      badgeClass: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border border-indigo-200 font-bold',
      style: 'color: #4f46e5; font-weight: bold;'
    };
  }

  const isRestOrHoliday = dayType === 'استراحة' || dayType.startsWith('عطلة');
  const isPastDay = currentDateObj.toDateString() !== new Date().toDateString() && currentDateObj < new Date();
  const isToday = currentDateObj.toDateString() === new Date().toDateString();

  const isMandatoryFlag = Boolean(
    dayLeave?.is_mandatory ||
    dayLeave?.reason?.includes('إجازة اعتيادية إجبارية') ||
    rec.notes?.includes('إجازة اعتيادية إجبارية')
  );
  const hasApprovedDayLeave = Boolean(dayLeave || rec.leaveLabel);

  // 2. إجازة رسمية معتمدة (يوم كامل) أو تأخر تجاوز الساعتين
  if (hasApprovedDayLeave || isMandatoryFlag) {
    const label = rec.leaveLabel || (dayLeave?.leave_type === 'dispatch' ? 'إيفاد' : dayLeave?.leave_type === 'sick' ? 'مرضية' : 'اعتيادية');

    if (isMandatoryFlag) {
      return {
        text: 'تأخر يتطلب المراجعة',
        badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-300 font-bold',
        style: 'color: #b45309; font-weight: bold;'
      };
    }

    if (rec.check_in && !rec._isEmpty) {
      if (shiftInfo?.isRoster && (shiftInfo.isEvening || shiftInfo.isNight)) {
        return {
          text: rec.check_out ? 'دوام مكتمل' : 'قيد الدوام',
          badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 font-bold',
          style: 'color: #047857; font-weight: bold;'
        };
      }
      return {
        text: 'دوام أثناء إجازة',
        badgeClass: 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300 border border-orange-300 font-bold',
        style: 'color: #c2410c; font-weight: bold;'
      };
    }
    return {
      text: rec.leaveAwaiting || dayLeave?.awaiting ? withAwaiting('إجازة', true) : `مجاز (${label})`,
      badgeClass: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300 font-bold',
      style: 'color: #1d4ed8; font-weight: bold;'
    };
  }

  // 3. يوم استراحة أو عطلة
  if (isRestOrHoliday) {
    // حالة السبت 5/12: استراحة مسبوقة بخفر الأمس + تسليم سليم (08:00..10:00) -> استراحة صافية بلا خطأ!
    if ((audit?.handoverValid || audit?.handoverPending) && !audit?.isDocumentaryOnly) {
      return {
        text: 'استراحة',
        badgeClass: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 font-bold',
        style: 'color: #475569; font-weight: bold;'
      };
    }
    if (audit?.handoverEarlyMins && audit.handoverEarlyMins > 0) {
      return {
        text: 'خروج مبكر (خفر)',
        badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 border border-rose-300 font-bold',
        style: 'color: #e11d48; font-weight: bold;'
      };
    }
    if (audit?.isVirtualHandoverOut) {
      return {
        text: 'بصمة افتراضية',
        badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 border border-rose-400 font-bold',
        style: 'color: #e11d48; font-weight: bold;'
      };
    }
    if ((rec.check_in || rec.check_out) && !rec._isEmpty) {
      const isRest = dayType === 'استراحة';
      return {
        text: isRest ? 'دوام في استراحة' : 'دوام في عطلة',
        badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 border border-emerald-300 font-bold',
        style: 'color: #047857; font-weight: bold;'
      };
    }
    if (rec._isEmpty && isToday && audit?.prevNightAttendanceProven) {
      return {
        text: 'دوام متصل مع الخفر',
        badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 font-bold',
        style: 'color: #047857; font-weight: bold;'
      };
    }
    if (dayDuty && rec._isEmpty) {
      return {
        text: getDutyLabel(dayDuty),
        badgeClass: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border border-indigo-200 font-bold',
        style: 'color: #4338ca; font-weight: bold;'
      };
    }
    return {
      text: dayType === 'استراحة' ? 'استراحة' : 'عطلة رسمية',
      badgeClass: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400 font-medium',
      style: 'color: #64748b;'
    };
  }

  // 4. تدقيق يوم عمل المناوب وفق نوافذ الشفتات (±2 ساعة — D172)
  if (audit?.isRosterAudit) {
    if (audit.allScheduledShiftsAbsent) {
      return {
        text: 'غائب',
        badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 font-bold',
        style: 'color: #be123c; font-weight: bold;'
      };
    }
    if (audit.morningAbsent || audit.eveningAbsent || audit.nightAbsent) {
      return {
        text: 'غياب جزئي',
        badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 border border-rose-300 font-bold',
        style: 'color: #be123c; font-weight: bold;'
      };
    }
    if (rec._isMidnightVirtual) {
      return {
        text: 'بصمة منتصف الليل',
        badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 border border-rose-400 font-bold',
        style: 'color: #e11d48; font-weight: bold;'
      };
    }
    if (audit.isVirtualHandoverOut || isVirtualCheckoutRecord(rec)) {
      return {
        text: 'بصمة افتراضية',
        badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 border border-rose-400 font-bold',
        style: 'color: #e11d48; font-weight: bold;'
      };
    }
    if (audit.nightMissingStartPunch) {
      return {
        text: 'نقص بصمة حضور',
        badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-300 font-bold',
        style: 'color: #b45309; font-weight: bold;'
      };
    }
    if (audit.handoverEarlyMins > 0) {
      return {
        text: 'خروج مبكر (خفر)',
        badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 border border-rose-300 font-bold',
        style: 'color: #e11d48; font-weight: bold;'
      };
    }
    if (audit.awaitingTodayShift) {
      return {
        text: 'أنهى خفر الأمس',
        badgeClass: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border border-indigo-200 font-bold',
        style: 'color: #4338ca; font-weight: bold;'
      };
    }
    if (audit.shiftEarlyOutMins > 60) {
      return {
        text: 'مغادرة مبكرة',
        badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 border border-rose-300 font-bold',
        style: 'color: #e11d48; font-weight: bold;'
      };
    }
    if (audit.morningLateMins > 0 || audit.eveningLateMins > 0 || audit.nightLateMins > 0) {
      return {
        text: 'متأخر',
        badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-300 font-bold',
        style: 'color: #b45309; font-weight: bold;'
      };
    }
    if (audit.shiftEarlyOutMins > 0) {
      return {
        text: 'مغادرة مبكرة',
        badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 font-bold',
        style: 'color: #b45309; font-weight: bold;'
      };
    }
    if (rec._midnightVerifiedOnNextDay) {
      return {
        text: 'دوام متصل (خفر)',
        badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 font-bold',
        style: 'color: #047857; font-weight: bold;'
      };
    }
  }

  // 5. يوم عمل اعتيادي (صباحي / خاص / باقي الحالات)
  if (!rec.check_in || rec._isEmpty) {
    if (isPastDay) {
      return {
        text: 'غائب',
        badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 font-bold',
        style: 'color: #be123c; font-weight: bold;'
      };
    }
    if (isToday) {
      if (audit?.prevNightAttendanceProven) {
        return {
          text: shiftInfo?.isRoster && shiftInfo?.isMorning ? 'دوام صباحي متصل مع الخفر' : 'دوام متصل مع الخفر',
          badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 font-bold',
          style: 'color: #047857; font-weight: bold;'
        };
      }
      return {
        text: 'لم يحضر بعد',
        badgeClass: 'bg-amber-50 text-amber-700 dark:bg-amber-950/30 dark:text-amber-400 font-medium',
        style: 'color: #b45309;'
      };
    }
    return {
      text: '--',
      badgeClass: 'text-slate-400',
      style: 'color: #94a3b8;'
    };
  }

  if (rec.check_in && !rec.check_out) {
    if (rec._midnightVerifiedOnNextDay) {
      return {
        text: 'دوام متصل (خفر)',
        badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 font-bold',
        style: 'color: #047857; font-weight: bold;'
      };
    }
    if (isShiftEndDuty) {
      const startLateMins = computeWallClockNetLateMins({
        rec,
        shiftInfo,
        hasApprovedDayLeave,
        isMandatoryLeave: isMandatoryFlag,
        isRestOrHoliday
      });
      if (startLateMins > 120) {
        return {
          text: 'تأخر يتطلب المراجعة',
          badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-300 font-bold',
          style: 'color: #b45309; font-weight: bold;'
        };
      }
      if (startLateMins > 0) {
        return {
          text: 'متأخر',
          badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-300 font-bold',
          style: 'color: #b45309; font-weight: bold;'
        };
      }
      return {
        text: getDutyLabel(dayDuty),
        badgeClass: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300 border border-indigo-300 font-bold',
        style: 'color: #4338ca; font-weight: bold;'
      };
    }
    if (isToday) {
      return {
        text: 'قيد الدوام',
        badgeClass: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300 border border-sky-300 font-bold',
        style: 'color: #0284c7; font-weight: bold;'
      };
    }
    return {
      text: 'بصمة افتراضية',
      badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 border border-rose-400 font-bold',
      style: 'color: #e11d48; font-weight: bold;'
    };
  }

  if (rec._isMidnightVirtual) {
    return {
      text: 'بصمة منتصف الليل',
      badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 border border-rose-400 font-bold',
      style: 'color: #e11d48; font-weight: bold;'
    };
  }

  if (isVirtualCheckoutRecord(rec)) {
    return {
      text: 'بصمة افتراضية',
      badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 border border-rose-400 font-bold',
      style: 'color: #e11d48; font-weight: bold;'
    };
  }

  const dynamicLateMins = computeWallClockNetLateMins({
    rec,
    shiftInfo,
    hasApprovedDayLeave,
    isMandatoryLeave: isMandatoryFlag,
    isRestOrHoliday
  });

  if (dynamicLateMins > 120) {
    return {
      text: 'تأخر يتطلب المراجعة',
      badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-300 font-bold',
      style: 'color: #b45309; font-weight: bold;'
    };
  }

  const dynamicEarlyMins = isShiftEndDuty
    ? 0
    : computeWallClockNetEarlyMins({
        rec,
        currentDateObj,
        shiftInfo,
        isRestOrHoliday
      });

  if (dynamicEarlyMins > 60) {
    return {
      text: 'مغادرة مبكرة',
      badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 border border-rose-300 font-bold',
      style: 'color: #e11d48; font-weight: bold;'
    };
  }

  if (dynamicLateMins > 0) {
    return {
      text: 'متأخر',
      badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-300 font-bold',
      style: 'color: #b45309; font-weight: bold;'
    };
  }

  if (dynamicEarlyMins > 0 || deficitMins > 0) {
    return {
      text: dynamicEarlyMins > 0 ? 'مغادرة مبكرة' : 'دوام غير مكتمل',
      badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 font-bold',
      style: 'color: #b45309; font-weight: bold;'
    };
  }

  if (dayDuty) {
    return {
      text: getDutyLabel(dayDuty),
      badgeClass: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300 border border-indigo-300 font-bold',
      style: 'color: #4338ca; font-weight: bold;'
    };
  }

  return {
    text: 'دوام مكتمل',
    badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 font-bold',
    style: 'color: #047857; font-weight: bold;'
  };
}

/**
 * توليد الملاحظات الذكية ديناميكياً وفق قواعد D172
 */
export function getTimesheetSmartNotes(params: {
  rec: any;
  dayType: string;
  currentDateObj: Date;
  shiftInfo: any;
  netMins: number;
  deficitMins: number;
  overtimeMins: number;
  dayLeave?: any;
  dayDuty?: any;
  timeLeaves?: any[];
}): string {
  const { rec, dayType, currentDateObj, shiftInfo, dayLeave, timeLeaves = [] } = params;
  const dayDuty = params.dayDuty || rec?._dayDuty || null;
  const isShiftEndDuty = Boolean(dayDuty && dayDuty.time_off_subtype !== 'mid_shift');
  const isMidShiftDuty = Boolean(dayDuty && dayDuty.time_off_subtype === 'mid_shift');
  const dutyNoteText = dayDuty
    ? `${getDutyLabel(dayDuty)}${dayDuty.destination ? ` — ${dayDuty.destination}` : ''}`
    : null;
  const notes: string[] = [];
  const audit: RosterAuditFlags | undefined = rec?._audit;

  const isRestOrHoliday = dayType === 'استراحة' || dayType.startsWith('عطلة');
  const isPastDay = currentDateObj.toDateString() !== new Date().toDateString() && currentDateObj < new Date();
  const isToday = currentDateObj.toDateString() === new Date().toDateString();

  // 1. يوم تعويضية معتمدة (أولوية عليا للصباحي والمناوب)
  if (audit?.isCompensatoryDay) {
    const compDateRef = audit.compensatoryWorkDate || '';
    const hasPunches = Boolean(rec.check_in || (Array.isArray(rec.raw_punches) && rec.raw_punches.length > 0));
    if (hasPunches && !rec._isEmpty) {
      notes.push('دوام في يوم تعويضية معتمدة');
    }
    notes.push(compDateRef ? `تعويضية عن يوم ${compDateRef}` : 'تعويضية معتمدة');
    return Array.from(new Set(notes)).join(' | ');
  }

  // 2. استراحة متكاملة أو عطلة للموظف الصباحي/المناوب (توثيق فقط بلا بصمة افتراضية!)
  if (audit?.isCompleteRestDay) {
    if (dutyNoteText) notes.push(dutyNoteText);
    if ((rec.check_in || rec.check_out) && !rec._isEmpty) {
      notes.push('دوام في يوم استراحة');
    }
    return notes.length ? Array.from(new Set(notes)).join(' | ') : '--';
  }

  // 3. يوم استراحة مسبوق بخفر (مثل السبت 5/12): تسليم الخفر موثق بتوقيت بغداد.
  if (isRestOrHoliday && shiftInfo?.isRoster && audit?.isRosterAudit) {
    if (rec._isEmpty && isToday && audit.prevNightAttendanceProven) {
      return 'دوام مستمر ومتصل بخفر الأمس (ينتهي 08:00 صباحاً)';
    }
    if (audit.handoverEarlyMins > 0) {
      notes.push(`⚠️ خروج مبكر من شفت الخفر (${formatMinsAr(audit.handoverEarlyMins)})`);
    } else if (audit.isVirtualHandoverOut) {
      notes.push('بصمة افتراضية الساعة 8:00 لإغلاق شفت الخفر');
    }
    // إذا حضر لاحقاً بعد 10:00 في يوم الاستراحة
    if (audit.isDocumentaryOnly) {
      notes.push('دوام في يوم استراحة');
    }
    if (audit.handoverPending) notes.push('إثبات منتصف الليل بانتظار تسليم خفر الأمس');
    if (audit.handoverValid && audit.handoverOutIso) {
      const time = getBaghdadDateParts(audit.handoverOutIso)?.hhmm;
      if (time) notes.push(`خروج من خفارة سابقة (${time})`);
    }
    return notes.length ? Array.from(new Set(notes)).join(' | ') : '--';
  }

  // 3.5 يوم عمل جارٍ (اليوم) بدون بصمة بعد لكنه متصل بخفر الأمس المثبت
  if (rec._isEmpty && isToday && audit?.prevNightAttendanceProven) {
    if (shiftInfo?.isRoster && shiftInfo?.isMorning) {
      return 'دوام مستمر — شفت صباحي متصل مع الخفر';
    }
    return 'دوام مستمر ومتصل بخفر الأمس';
  }

  // 4. الدوام في يوم عطلة أو إجازة للصباحي (توثيقي فقط بلا خروج افتراضي)
  const isMandatoryLeave = Boolean(
    dayLeave?.is_mandatory ||
    dayLeave?.reason?.includes('إجازة اعتيادية إجبارية') ||
    rec.notes?.includes('إجازة اعتيادية إجبارية')
  );
  const hasApprovedDayLeave = Boolean(dayLeave || rec.leaveLabel);

  if (!shiftInfo?.isRoster && isRestOrHoliday && rec.check_in && !rec._isEmpty) {
    notes.push(dayType === 'استراحة' ? 'دوام في يوم عطلة' : `دوام في يوم ${dayType}`);
    return notes.join(' | ');
  }

  if (shiftInfo?.hasExemption || rec.leaveLabel === 'تفرغ رسمي' || shiftInfo?.label === 'تفرغ') {
    if (rec.check_in && !rec._isEmpty) notes.push('دوام في يوم تفرغ رسمي');
    else notes.push('تفرغ رسمي معتمد');
  }

  if (hasApprovedDayLeave && !isMandatoryLeave) {
    const label = rec.leaveLabel || (dayLeave?.leave_type === 'dispatch' ? 'إيفاد' : dayLeave?.leave_type === 'sick' ? 'مرضية' : 'اعتيادية');
    if (rec.check_in && !rec._isEmpty) {
      if (shiftInfo?.isRoster && (shiftInfo.isEvening || shiftInfo.isNight)) {
        notes.push(`إجازة (${label}) للشفت الأول وحضور للشفت التالي`);
      } else {
        notes.push(`دوام في يوم إجازة معتمدة (${label})`);
        return notes.join(' | ');
      }
    } else {
      notes.push(rec.leaveAwaiting || dayLeave?.awaiting ? `${withAwaiting('إجازة', true)} (${label})` : `إجازة معتمدة (${label})`);
    }
  }

  if (shiftInfo?.partialLeaveLabel) notes.push(`${withAwaiting('إجازة اعتيادية', shiftInfo.partialLeaveAwaiting)} (${shiftInfo.partialLeaveLabel})`);

  // 5. الإجازات الزمنية المعتمدة والواجب الرسمي المعتمد
  if (dutyNoteText) {
    notes.push(dutyNoteText);
  }
  if (timeLeaves.length > 0) {
    timeLeaves.forEach(tl => {
      const dur = tl.time_duration_minutes || 0;
      if (dur <= 0 || tl.status === 'canceled') return;
      let timeRange = '';
      if (tl.leave_start_time && tl.leave_end_time) {
        timeRange = ` من ${tl.leave_start_time.substring(0, 5)} إلى ${tl.leave_end_time.substring(0, 5)}`;
      }
      notes.push(timeOffLabel(`${dur} دقيقة${timeRange}`, tl.awaiting));
    });
  }

  // 6. طوارئ وجهاز غير معتمد
  if (rec.notes?.includes('تثبيت بطلب الموظف') || rec.notes?.includes('طلب الموظف')) {
    const match = rec.notes?.match(/تثبيت بطلب الموظف:\s*([^)|]+)/);
    const reason = match ? match[1].trim() : 'وضع طارئ';
    notes.push(`⚠️ تثبيت بطلب الموظف: ${reason}`);
  }
  if (rec.is_device_pending) {
    notes.push('⚠️ جهاز غير معتمد');
  }

  // 7. ملاحظات تدقيق يوم عمل المناوب (D172: نوافذ ±2 ساعة + بلا تكليف + إغلاق خفر الأمس + منتصف الليل)
  if (audit?.isRosterAudit && !isRestOrHoliday) {
    // إغلاق خفر الأمس صباحاً
    if (audit.handoverEarlyMins > 0) {
      notes.push(`⚠️ خروج مبكر من شفت الخفر (${formatMinsAr(audit.handoverEarlyMins)})`);
    } else if (audit.isVirtualHandoverOut) {
      notes.push('بصمة افتراضية الساعة 8:00 لإغلاق شفت الخفر');
    } else if (audit.handoverValid && audit.handoverOutIso) {
      const hParts = parseISO(audit.handoverOutIso);
      const hhmm = isValid(hParts) ? format(hParts, 'HH:mm') : '08:00';
      if (audit.awaitingTodayShift) {
        notes.push(`أنهى خفر الأمس (${hhmm}) — بانتظار بدء الشفت (${audit.todayShiftStartLabel || '20:00'})`);
      } else if (audit.allScheduledShiftsAbsent || audit.morningAbsent || audit.eveningAbsent || audit.nightAbsent) {
        notes.push(`أنهى خفر الأمس (${hhmm})`);
      }
    }

    // بصمات الشفتات غير المكلّف بها
    if (audit.unscheduledMorningPunch) {
      notes.push('حضور شفت صباحي بلا تكليف');
    }
    if (audit.unscheduledEveningPunch) {
      notes.push('حضور شفت مسائي بلا تكليف');
    }
    if (audit.unscheduledNightPunch) {
      notes.push('حضور شفت خفر بلا تكليف');
    }

    // الغياب عن الشفتات المكلّف بها (مجمّع بأناقة: شفت / شفتي / شفتات)
    const missingShifts: string[] = [];
    if (audit.morningAbsent) missingShifts.push('الصباحي');
    if (audit.eveningAbsent) missingShifts.push('المسائي');
    if (audit.nightAbsent) missingShifts.push('الخفر');
    if (missingShifts.length === 1) {
      notes.push(`⚠️ غياب عن شفت ${missingShifts[0]}`);
    } else if (missingShifts.length === 2) {
      notes.push(`⚠️ غياب عن شفتي ${missingShifts[0]} و${missingShifts[1]}`);
    } else if (missingShifts.length >= 3) {
      notes.push(`⚠️ غياب عن شفتات ${missingShifts.join(' و')}`);
    }

    // التأخيرات داخل نافذة الساعتين لكل شفت
    if (audit.morningLateMins > 0) {
      notes.push(`تأخير في الشفت الصباحي (${formatMinsAr(audit.morningLateMins)})`);
    }
    if (audit.eveningLateMins > 0) {
      notes.push(`تأخير في الشفت المسائي (${formatMinsAr(audit.eveningLateMins)})`);
    }
    if (audit.nightLateMins > 0) {
      notes.push(`تأخير في شفت الخفر (${formatMinsAr(audit.nightLateMins)})`);
    }

    // استثناء الخفر الوحيد بدون بصمة بداية (حاضر بعد 22:00 / منتصف الليل)
    if (audit.nightMissingStartPunch) {
      notes.push('⚠️ نقص بصمة حضور للخفر');
    }

    // بصمة منتصف الليل الافتراضية أو خروج افتراضي أو خروج مبكر حقيقي (فقط إذا لم يكن غائباً عن كافة الشفتات!)
    if (!audit.allScheduledShiftsAbsent) {
      if (rec._isMidnightVirtual) {
        notes.push('بصمة منتصف الليل افتراضية');
      } else if (isVirtualCheckoutRecord(rec) && !audit.isVirtualHandoverOut) {
        notes.push('بصمة افتراضية لعدم وجود بصمة خروج');
      } else if (audit.shiftEarlyOutMins > 0) {
        notes.push(`⚠️ خروج مبكر (${formatMinsAr(audit.shiftEarlyOutMins)})`);
      }
    }

    // البصمات الإضافية والملاحظات اليدوية الصرفة
    if (Array.isArray(rec.raw_punches) && rec.raw_punches.length > 6) {
      notes.push(`توجد بصمات إضافية (${rec.raw_punches.length} بصمات)`);
    }
    for (const mNote of extractManualNotesOnly(rec.notes)) {
      if (!notes.some(n => n.includes(mNote) || mNote.includes(n))) notes.push(mNote);
    }

    const uniqueRosterNotes = Array.from(new Set(notes));
    return uniqueRosterNotes.length === 0 ? '--' : uniqueRosterNotes.join(' | ');
  }

  // 8. يوم عمل اعتيادي للصباحي (وغير المناوبين)
  const netLateMins = computeWallClockNetLateMins({
    rec,
    shiftInfo,
    hasApprovedDayLeave,
    isMandatoryLeave,
    isRestOrHoliday
  });

  if (!isRestOrHoliday && rec.check_in && !rec._isEmpty) {
    if (isMandatoryLeave || netLateMins > 120) {
      notes.push(
        netLateMins > 0
          ? `⚠️ تأخير تجاوز الساعتين (${formatMinsAr(netLateMins)})`
          : '⚠️ تأخير تجاوز الساعتين'
      );
    } else if (netLateMins > 0) {
      notes.push(`تأخير صباحي (${formatMinsAr(netLateMins)})`);
    }
  }

  const netEarlyMins = isShiftEndDuty
    ? 0
    : computeWallClockNetEarlyMins({
        rec,
        currentDateObj,
        shiftInfo,
        isRestOrHoliday
      });
  if (netEarlyMins > 0) {
    notes.push(`⚠️ خروج مبكر (${formatMinsAr(netEarlyMins)})`);
  }

  if (rec._isMidnightVirtual) {
    notes.push('بصمة منتصف الليل افتراضية');
  } else if (!isShiftEndDuty && isVirtualCheckoutRecord(rec)) {
    notes.push('بصمة افتراضية لعدم وجود بصمة خروج');
  } else if (!isShiftEndDuty && !isRestOrHoliday && rec.check_in && !rec.check_out && !rec._isEmpty && !rec._midnightVerifiedOnNextDay) {
    if (isPastDay) notes.push('بصمة افتراضية لعدم وجود بصمة خروج');
    else if (isToday && !isMandatoryLeave) notes.push('قيد الدوام');
  }

  if (!isRestOrHoliday && (!rec.check_in || rec._isEmpty)) {
    if (isPastDay && !hasApprovedDayLeave && !isMandatoryLeave && !shiftInfo?.hasExemption) {
      notes.push(dayDuty ? 'غياب (لم يتم تسجيل بصمة بداية الدوام)' : 'غياب بدون إجازة معتمدة');
    }
  }

  if (!shiftInfo?.isRoster && !isMidShiftDuty && rec.time_leave_out && rec.time_leave_return) {
    try {
      const outD = parseISO(rec.time_leave_out);
      const retD = parseISO(rec.time_leave_return);
      if (isValid(outD) && isValid(retD)) {
        const breakMins = differenceInMinutes(retD, outD);
        if (breakMins > 0) notes.push(`مغادرة مؤقتة (${formatMinsAr(breakMins)})`);
      }
    } catch { }
  } else if (!shiftInfo?.isRoster && !isMidShiftDuty && rec.time_leave_out && !rec.time_leave_return && !rec.check_out) {
    notes.push('⚠️ مغادرة مؤقتة بدون عودة');
  }

  if (
    (rec.admin_notes && rec.admin_notes.includes('بصمات إضافية')) ||
    (Array.isArray(rec.raw_punches) && rec.raw_punches.length > 6)
  ) {
    const count = Array.isArray(rec.raw_punches) ? rec.raw_punches.length : 7;
    notes.push(`توجد بصمات إضافية (${count} بصمات)`);
  }

  for (const mNote of extractManualNotesOnly(rec.notes)) {
    if (!notes.some(n => n.includes(mNote) || mNote.includes(n))) {
      notes.push(mNote);
    }
  }

  const uniqueNotes = Array.from(new Set(notes));
  return uniqueNotes.length === 0 ? '--' : uniqueNotes.join(' | ');
}
