import { parseISO, isValid, differenceInMinutes, format } from 'date-fns';
import { parseTimeToMinutes } from './shiftScheduleUtils';

export interface DayStatusResult {
  text: string;
  badgeClass: string;
  style: string; // للتصدير إلى PDF
}

export interface SmartNoteItem {
  text: string;
  type: 'info' | 'warning' | 'danger' | 'success';
}

/**
 * تنسيق المدة باللغة العربية بأسلوب إداري موجز ودقيق
 */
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

/**
 * هل السجل يمثل امتداد خفارة ليلة الأمس؟
 */
function isShiftExtensionRecord(rec: any): boolean {
  return Boolean(
    rec?.notes && (
      rec.notes.includes('انصراف خفارة ممتدة') ||
      rec.notes.includes('امتداد شفت ليلة الأمس') ||
      rec.notes.includes('خفارة ممتدة')
    )
  );
}

/**
 * هل السجل يحمل بصمة خروج افتراضية من النظام؟
 */
function isVirtualCheckoutRecord(rec: any): boolean {
  return Boolean(
    rec?.check_out_is_virtual ||
    rec?.notes?.includes('خروج نهائي افتراضي') ||
    rec?.notes?.includes('بصمة خروج افتراضية')
  );
}

/**
 * حساب صافي دقائق التأخير ديناميكياً بالساعة/الدقيقة المعروضة (HH:MM) دون بتر الثواني
 */
function computeWallClockNetLateMins(params: {
  rec: any;
  shiftInfo?: any;
  hasApprovedDayLeave: boolean;
  isMandatoryLeave: boolean;
  isRestOrHoliday: boolean;
}): number {
  const { rec, shiftInfo, hasApprovedDayLeave, isMandatoryLeave, isRestOrHoliday } = params;
  if (!rec?.check_in || rec._isEmpty || !shiftInfo?.expectedIn || isRestOrHoliday) return 0;
  if (isShiftExtensionRecord(rec)) return 0;

  // إجازة معتمدة عادية (غير إجبارية) لغير المناوب المتعدد الشفتات لا يُحتسب معها تأخير صباحي
  if (hasApprovedDayLeave && !isMandatoryLeave && !shiftInfo.isRoster) {
    return 0;
  }

  try {
    const inDate = parseISO(rec.check_in);
    if (!isValid(inDate)) return 0;

    let expectedTimeStr: string = shiftInfo.expectedIn;
    // إذا كان الموظف مناوباً ولديه إجازة معتمدة، تسقط النوبة الأولى ونقارن بوقت النوبة التالية
    if (hasApprovedDayLeave && !isMandatoryLeave && shiftInfo.isRoster) {
      if (shiftInfo.isEvening && shiftInfo.isNight) {
        expectedTimeStr = '20:00';
      } else if (shiftInfo.isMorning && shiftInfo.isEvening) {
        expectedTimeStr = '14:30';
      } else {
        return 0;
      }
    }

    const expectedInMins = parseTimeToMinutes(expectedTimeStr, 8 * 60);
    const inClockMins = inDate.getHours() * 60 + inDate.getMinutes();
    const grace = typeof shiftInfo.graceMinutes === 'number'
      ? shiftInfo.graceMinutes
      : (!shiftInfo.isRoster && expectedTimeStr === '08:00' ? 30 : 0);

    const netLate = (inClockMins - expectedInMins) - grace;
    return netLate > 0 ? netLate : 0;
  } catch {
    return 0;
  }
}

/**
 * حساب صافي دقائق الخروج المبكر ديناميكياً بالساعة/الدقيقة المعروضة (HH:MM)
 * يعالج بتر الثواني بحيث يُرصد حتى الخروج المبكر بدقيقة واحدة (مثلاً 14:29 مقابل 14:30)
 */
function computeWallClockNetEarlyMins(params: {
  rec: any;
  currentDateObj: Date;
  shiftInfo?: any;
  isRestOrHoliday: boolean;
}): number {
  const { rec, currentDateObj, shiftInfo, isRestOrHoliday } = params;
  if (!rec?.check_out || rec._isEmpty || isRestOrHoliday || !shiftInfo) return 0;
  if (isVirtualCheckoutRecord(rec)) return 0;

  try {
    const outDate = parseISO(rec.check_out);
    if (!isValid(outDate)) return 0;

    if (shiftInfo.isRoster && shiftInfo.isNight) {
      // في اليوم الأول للخفر لا يُحسب الخروج المبكر لأن الشفت مستمر لليوم التالي بعد 00:00
      if (format(outDate, 'yyyy-MM-dd') === format(currentDateObj, 'yyyy-MM-dd')) {
        return 0;
      }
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
    if (isOvernight && format(outDate, 'yyyy-MM-dd') === format(currentDateObj, 'yyyy-MM-dd')) {
      return 0;
    }

    const outClockMins = outDate.getHours() * 60 + outDate.getMinutes();
    const early = endMins - outClockMins;
    return early > 0 ? early : 0;
  } catch {
    return 0;
  }
}

/**
 * تنقية الملاحظات المخزنة تاريخياً في قاعدة البيانات (rec.notes):
 * تزيل كافة النصوص التلقائية القديمة ومصطلحات الكود الداخلي وتُبقي فقط الملاحظات اليدوية/الاستثنائية الصالحة.
 */
function extractManualNotesOnly(rawNotes: string | undefined | null): string[] {
  if (!rawNotes || !rawNotes.trim()) return [];

  const LEGACY_AUTO_PATTERNS: RegExp[] = [
    /خروج نهائي افتراضي/i,
    /بصمة خروج افتراضية/i,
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
    // إذا كان الجزء كله من النصوص التلقائية أو القديمة المُعاد حسابها ديناميكياً -> يُهمل بالكامل
    if (LEGACY_AUTO_PATTERNS.some((rx) => rx.test(seg))) {
      continue;
    }
    const cleaned = seg.replace(/^\(|\)$/g, '').trim();
    if (cleaned.length > 2 && !kept.includes(cleaned)) {
      kept.push(cleaned);
    }
  }
  return kept;
}

/**
 * تحديد الحالة الدقيقة لليوم في تقرير البصمة (Timesheets)
 * مع الحذف النهائي والتام لكلمة "حاضر" من القاموس
 * وإعادة الاحتساب الديناميكي لكل شهر (الحالي والشهور السابقة) وفق أحدث الضوابط
 */
export function getTimesheetDayStatus(params: {
  rec: any;
  dayType: string; // 'يوم عمل' | 'استراحة' | 'عطلة' | 'عطلة: ...'
  currentDateObj: Date;
  shiftInfo?: any;
  deficitMins: number;
  dayLeave?: any;
  timeLeaves?: any[];
}): DayStatusResult {
  const { rec, dayType, currentDateObj, shiftInfo, deficitMins, dayLeave } = params;

  // 1. جهاز غير معتمد
  if (rec.is_device_pending) {
    return {
      text: 'معلق (جهاز جديد)',
      badgeClass: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300 border border-red-300 font-bold',
      style: 'color: #b91c1c; font-weight: bold;'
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

  // حساب التأخير الديناميكي لاكتشاف التأخر المتجاوز للساعتين حتى لو كانت الملاحظة القديمة غير مكتملة
  const isMandatoryFlag = Boolean(
    dayLeave?.is_mandatory ||
    dayLeave?.reason?.includes('إجازة اعتيادية إجبارية') ||
    rec.notes?.includes('إجازة اعتيادية إجبارية')
  );
  const hasApprovedDayLeave = Boolean(dayLeave || rec.leaveLabel);
  const dynamicLateMins = computeWallClockNetLateMins({
    rec,
    shiftInfo,
    hasApprovedDayLeave,
    isMandatoryLeave: isMandatoryFlag,
    isRestOrHoliday
  });

  // 2. إجازة رسمية معتمدة (يوم كامل) أو تأخر تجاوز الساعتين
  if (hasApprovedDayLeave || isMandatoryFlag) {
    const label = rec.leaveLabel || (dayLeave?.leave_type === 'sick' ? 'مرضية' : 'اعتيادية');

    if (isMandatoryFlag) {
      return {
        text: 'تأخر يتطلب المراجعة',
        badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-300 font-bold',
        style: 'color: #b45309; font-weight: bold;'
      };
    }

    if (rec.check_in && !rec._isEmpty) {
      // إذا كان الموظف مناوباً ولديه أكثر من شفت، فالإجازة تسقط الشفت الأول والبصمة للشفت التالي وفق Flowchart 2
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
      text: `مجاز (${label})`,
      badgeClass: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300 font-bold',
      style: 'color: #1d4ed8; font-weight: bold;'
    };
  }

  // 3. يوم استراحة أو عطلة
  if (isRestOrHoliday) {
    if (rec.check_in && !rec._isEmpty) {
      if (isShiftExtensionRecord(rec)) {
        return {
          text: 'خفارة ممتدة',
          badgeClass: 'bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-300 border border-teal-300 font-bold',
          style: 'color: #0f766e; font-weight: bold;'
        };
      }

      const isRest = dayType === 'استراحة';
      return {
        text: isRest ? 'دوام في استراحة' : 'دوام في عطلة',
        badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 border border-emerald-300 font-bold',
        style: 'color: #047857; font-weight: bold;'
      };
    }
    // لم يسجل بصمات في الاستراحة/العطلة
    return {
      text: dayType === 'استراحة' ? 'استراحة' : 'عطلة رسمية',
      badgeClass: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400 font-medium',
      style: 'color: #64748b;'
    };
  }

  // 4. يوم عمل اعتيادي (Working Day)
  const isPastDay = currentDateObj.toDateString() !== new Date().toDateString() && currentDateObj < new Date();
  const isToday = currentDateObj.toDateString() === new Date().toDateString();

  // أ) لم يثبت أي بصمة إطلاقاً
  if (!rec.check_in || rec._isEmpty) {
    if (isPastDay) {
      return {
        text: 'غائب',
        badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 font-bold',
        style: 'color: #be123c; font-weight: bold;'
      };
    }
    if (isToday) {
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

  // ب) لديه بصمة دخول فقط بدون بصمة خروج حقيقية
  if (rec.check_in && !rec.check_out) {
    // يوم الخفر الأول المتصل ببصمة منتصف الليل في اليوم التالي (00:00–00:30): دوام متصل أصولياً
    if (rec._midnightVerifiedOnNextDay) {
      if (rec.status === 'late' || dynamicLateMins > 0) {
        return {
          text: 'متأخر',
          badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-300 font-bold',
          style: 'color: #b45309; font-weight: bold;'
        };
      }
      return {
        text: 'دوام متصل (خفر)',
        badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 font-bold',
        style: 'color: #047857; font-weight: bold;'
      };
    }
    if (isToday) {
      return {
        text: 'قيد الدوام',
        badgeClass: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300 border border-sky-300 font-bold',
        style: 'color: #0284c7; font-weight: bold;'
      };
    }
    // توحيد معاملة غياب بصمة الخروج في يوم ماضٍ — نفس الحالة بغض النظر عن حالة الدخول
    return {
      text: 'بصمة افتراضية',
      badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 border border-rose-400 font-bold',
      style: 'color: #e11d48; font-weight: bold;'
    };
  }

  // ج) بصمة منتصف الليل الافتراضية (لمناوب الخفر الذي لم يبصم في نافذة 23:30–00:30)
  if (rec._isMidnightVirtual) {
    return {
      text: 'بصمة منتصف الليل',
      badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 border border-rose-400 font-bold',
      style: 'color: #e11d48; font-weight: bold;'
    };
  }

  // د) بصمة خروج افتراضية من النظام
  if (isVirtualCheckoutRecord(rec)) {
    return {
      text: 'بصمة افتراضية',
      badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 border border-rose-400 font-bold',
      style: 'color: #e11d48; font-weight: bold;'
    };
  }

  // د) تأخير تجاوز الساعتين (ديناميكياً)
  if (dynamicLateMins > 120) {
    return {
      text: 'تأخر يتطلب المراجعة',
      badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-300 font-bold',
      style: 'color: #b45309; font-weight: bold;'
    };
  }

  // هـ) فحص الخروج المبكر الديناميكي (بدقة الدقيقة الواحدة)
  const dynamicEarlyMins = computeWallClockNetEarlyMins({
    rec,
    currentDateObj,
    shiftInfo,
    isRestOrHoliday
  });

  if (shiftInfo?.isRoster && shiftInfo.isNight && dynamicEarlyMins > 120) {
    return {
      text: 'مغادرة الخفر مبكراً',
      badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 border border-rose-300 font-bold',
      style: 'color: #e11d48; font-weight: bold;'
    };
  }

  if (dynamicEarlyMins > 60) {
    return {
      text: 'انصراف مبكر',
      badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 border border-rose-300 font-bold',
      style: 'color: #e11d48; font-weight: bold;'
    };
  }

  if (rec.status === 'late' || dynamicLateMins > 0) {
    return {
      text: 'متأخر',
      badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-300 font-bold',
      style: 'color: #b45309; font-weight: bold;'
    };
  }

  if (dynamicEarlyMins > 0 || deficitMins > 0) {
    return {
      text: 'نقص ساعات',
      badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 font-bold',
      style: 'color: #b45309; font-weight: bold;'
    };
  }

  // دوام تام مكتمل أصولياً
  return {
    text: 'دوام مكتمل',
    badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 font-bold',
    style: 'color: #047857; font-weight: bold;'
  };
}

/**
 * توليد الملاحظات الذكية ديناميكياً من أوقات البصمة الفعلية وأحدث الضوابط
 * (تُعرض النتيجة الإدارية المختصرة فقط — بلا تكرار وبلا مصطلحات كود داخلي وبلا نصوص قديمة عالقة)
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
  timeLeaves?: any[];
}): string {
  const { rec, dayType, currentDateObj, shiftInfo, dayLeave, timeLeaves = [] } = params;
  const notes: string[] = [];

  const isRestOrHoliday = dayType === 'استراحة' || dayType.startsWith('عطلة');
  const isPastDay = currentDateObj.toDateString() !== new Date().toDateString() && currentDateObj < new Date();
  const isToday = currentDateObj.toDateString() === new Date().toDateString();

  // 1. الدوام في يوم استراحة أو عطلة
  if (isRestOrHoliday && rec.check_in && !rec._isEmpty) {
    if (isShiftExtensionRecord(rec)) {
      notes.push('انصراف خفارة ممتدة');
    } else if (dayType === 'استراحة') {
      notes.push('دوام في يوم استراحة');
    } else {
      notes.push(`دوام في ${dayType}`);
    }
  }

  // 2. تفرغ رسمي أسبوعي معتمد
  if (shiftInfo?.hasExemption || rec.leaveLabel === 'تفرغ رسمي' || shiftInfo?.label === 'تفرغ') {
    if (rec.check_in && !rec._isEmpty) {
      notes.push('دوام في يوم تفرغ رسمي');
    } else {
      notes.push('تفرغ رسمي معتمد');
    }
  }

  // 3. إجازة اليوم الكامل المعتمدة (غير الإجبارية؛ التأخر > ساعتين يُعالج موحداً في البند 6 منعاً للتكرار)
  const isMandatoryLeave = Boolean(
    dayLeave?.is_mandatory ||
    dayLeave?.reason?.includes('إجازة اعتيادية إجبارية') ||
    rec.notes?.includes('إجازة اعتيادية إجبارية')
  );
  const hasApprovedDayLeave = Boolean(dayLeave || rec.leaveLabel);

  if (hasApprovedDayLeave && !isMandatoryLeave) {
    const label = rec.leaveLabel || (dayLeave?.leave_type === 'sick' ? 'مرضية' : 'اعتيادية');
    if (rec.check_in && !rec._isEmpty) {
      if (shiftInfo?.isRoster && (shiftInfo.isEvening || shiftInfo.isNight)) {
        notes.push(`إجازة (${label}) للشفت الأول وحضور للشفت التالي`);
      } else {
        notes.push(`⚠️ دوام أثناء إجازة (${label})`);
      }
    } else {
      notes.push(`إجازة معتمدة (${label})`);
    }
  }

  // 4. الإجازات الزمنية المعتمدة
  if (timeLeaves.length > 0) {
    timeLeaves.forEach(tl => {
      const dur = tl.time_duration_minutes || 0;
      if (dur <= 0 || tl.status === 'canceled') return;
      let timeRange = '';
      if (tl.leave_start_time && tl.leave_end_time) {
        timeRange = ` من ${tl.leave_start_time.substring(0, 5)} إلى ${tl.leave_end_time.substring(0, 5)}`;
      }
      notes.push(`إجازة زمنية (${dur} دقيقة${timeRange})`);
    });
  }

  // 5. بصمات بطلب الموظف (حالات الطوارئ) + جهاز غير معتمد
  if (rec.notes?.includes('تثبيت بطلب الموظف') || rec.notes?.includes('طلب الموظف')) {
    const match = rec.notes?.match(/تثبيت بطلب الموظف:\s*([^)|]+)/);
    const reason = match ? match[1].trim() : 'وضع طارئ';
    notes.push(`⚠️ تثبيت بطلب الموظف: ${reason}`);
  }
  if (rec.is_device_pending) {
    notes.push('⚠️ جهاز غير معتمد');
  }

  // 6. التأخير في بداية الدوام (حساب ديناميكي موحد بالساعة/الدقيقة — النتيجة فقط دون نصوص الإشعارات)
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
      if (shiftInfo?.isRoster) {
        notes.push(`تأخير في بداية الدوام (${formatMinsAr(netLateMins)})`);
      } else {
        notes.push(`تأخير صباحي (${formatMinsAr(netLateMins)})`);
      }
    }
  }

  // 7. الخروج المبكر (حساب ديناميكي بالساعة/الدقيقة — يرصد حتى دقيقة واحدة)
  const netEarlyMins = computeWallClockNetEarlyMins({
    rec,
    currentDateObj,
    shiftInfo,
    isRestOrHoliday
  });

  if (netEarlyMins > 0) {
    if (shiftInfo?.isRoster && shiftInfo.isNight) {
      if (netEarlyMins > 30) {
        notes.push(`⚠️ خروج مبكر من الخفر (${formatMinsAr(netEarlyMins)})`);
      }
    } else {
      notes.push(`⚠️ خروج مبكر (${formatMinsAr(netEarlyMins)})`);
    }
  }

  // 8. بصمة الخروج الافتراضية أو غياب بصمة الخروج أو بصمة منتصف الليل (معزولة تماماً عن الدخول وبصياغة واحدة حتمية)
  if (rec._isMidnightVirtual) {
    notes.push('بصمة منتصف الليل افتراضية');
  } else if (isVirtualCheckoutRecord(rec)) {
    notes.push('بصمة افتراضية لعدم وجود بصمة خروج');
  } else if (!isRestOrHoliday && rec.check_in && !rec.check_out && !rec._isEmpty && !rec._midnightVerifiedOnNextDay) {
    if (isPastDay) {
      notes.push('بصمة افتراضية لعدم وجود بصمة خروج');
    } else if (isToday && !isMandatoryLeave) {
      notes.push('قيد الدوام');
    }
  }

  if (rec.notes?.includes('دخول اولي افتراضي') || rec.notes?.includes('دخول أولي افتراضي')) {
    notes.push('بصمة دخول افتراضية (خفر ممتد)');
  }

  // 9. غياب تام في يوم عمل ماضٍ
  if (!isRestOrHoliday && (!rec.check_in || rec._isEmpty)) {
    if (isPastDay && !hasApprovedDayLeave && !isMandatoryLeave && !shiftInfo?.hasExemption) {
      notes.push('غياب بدون إجازة معتمدة');
    }
  }

  // 10. مغادرة مؤقتة خلال الدوام (للصباحي فقط)
  if (!shiftInfo?.isRoster && rec.time_leave_out && rec.time_leave_return) {
    try {
      const outD = parseISO(rec.time_leave_out);
      const retD = parseISO(rec.time_leave_return);
      if (isValid(outD) && isValid(retD)) {
        const breakMins = differenceInMinutes(retD, outD);
        if (breakMins > 0) {
          notes.push(`مغادرة مؤقتة (${formatMinsAr(breakMins)})`);
        }
      }
    } catch { }
  } else if (!shiftInfo?.isRoster && rec.time_leave_out && !rec.time_leave_return && !rec.check_out) {
    notes.push('⚠️ مغادرة مؤقتة بدون عودة');
  }

  // 11. غياب الشفت المسائي للمناوب (مسائي + خفر) عند الحضور في شفت الخفر
  if (shiftInfo?.isRoster && shiftInfo.isEvening && shiftInfo.isNight && rec.check_in && !rec._isEmpty) {
    try {
      const inDate = parseISO(rec.check_in);
      if (isValid(inDate)) {
        const inMins = inDate.getHours() * 60 + inDate.getMinutes();
        if (inMins >= 19 * 60 + 30 && !notes.some(n => n.includes('غياب الشفت المسائي'))) {
          notes.unshift('🚨 غياب الشفت المسائي');
        }
      }
    } catch { }
  }

  // 12. تنبيه البصمات الإضافية بعد السادسة
  if (
    (rec.admin_notes && rec.admin_notes.includes('بصمات إضافية')) ||
    (Array.isArray(rec.raw_punches) && rec.raw_punches.length > 6)
  ) {
    const count = Array.isArray(rec.raw_punches) ? rec.raw_punches.length : 7;
    notes.push(`توجد بصمات إضافية (${count} بصمات)`);
  }

  // 13. إلحاق الملاحظات اليدوية/الاستثنائية الصرفة فقط بعد استبعاد كامل النصوص التلقائية والتاريخية
  const manualNotes = extractManualNotesOnly(rec.notes);
  for (const mNote of manualNotes) {
    if (!notes.some(n => n.includes(mNote) || mNote.includes(n))) {
      notes.push(mNote);
    }
  }

  const uniqueNotes = Array.from(new Set(notes));
  return uniqueNotes.length === 0 ? '--' : uniqueNotes.join(' | ');
}
