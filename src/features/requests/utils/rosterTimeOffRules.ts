/**
 * rosterTimeOffRules.ts
 * محرك قواعد الإجازات الزمنية للمناوبين والدوام الثابت (الكتل المتصلة + العطل + امتداد الخفر)
 * النواة المعمارية: FE-LEV-01 (B.R.I.C.K.)
 */

export interface ScheduleDayInput {
  day_of_week?: number;
  is_rest_day?: boolean | null;
  is_morning?: boolean | null;
  is_evening?: boolean | null;
  is_night?: boolean | null;
  start_time?: string | null;
  end_time?: string | null;
}

export interface DutyTimeWindows {
  rosterMorningStart: string;
  rosterMorningEnd: string;
  fixedMorningStart: string;
  fixedMorningEnd: string;
  fixedMorningGraceStart: string;
  fixedMorningGraceEnd: string;
  eveningStart: string;
  eveningEnd: string;
  nightStart: string;
  nightEnd: string;
}

export interface ConnectedShiftBlock {
  key: 'fixed' | 'morning' | 'evening' | 'night' | 'morning_evening' | 'evening_night' | 'full_day';
  label: string;
  start: string;
  end: string;
  crossesMidnight: boolean;
  includesNight: boolean;
  connectedFromPrevNight: boolean;
  allowStart: boolean;
  allowMid: boolean;
  allowEnd: boolean;
  startDisabledReason: string | null;
  endDisabledReason: string | null;
  containsTime: (timeStr: string) => boolean;
}

export interface TimeOffScheduleEvaluation {
  dateStr: string;
  dayNameAr: string;
  isRosterSchedule: boolean;
  canRequest: boolean;
  isHolidayOrWeekend: boolean;
  isRestDay: boolean;
  connectedFromPrevNight: boolean;
  isCurrentlyOnDuty: boolean;
  scheduleSummary: string;
  dayBlockedReason: string | null;
  blocks: ConnectedShiftBlock[];
}

export const DEFAULT_DUTY_WINDOWS: DutyTimeWindows = {
  rosterMorningStart: '08:30',
  rosterMorningEnd: '14:30',
  fixedMorningStart: '08:00',
  fixedMorningEnd: '15:00',
  fixedMorningGraceStart: '08:30',
  fixedMorningGraceEnd: '14:30',
  eveningStart: '14:30',
  eveningEnd: '20:00',
  nightStart: '20:00',
  nightEnd: '08:00',
};

const ARABIC_DAYS = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const ENGLISH_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function timeToMinutes(time?: string | null): number {
  if (!time) return 0;
  const parts = String(time).trim().split(':');
  if (parts.length < 2) return 0;
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

export function minutesToHHMM(totalMinutes: number): string {
  const norm = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const h = Math.floor(norm / 60);
  const m = norm % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function getSafeDayOfWeek(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return 0;
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).getUTCDay();
}

export function getArabicDayName(dateStr: string): string {
  return ARABIC_DAYS[getSafeDayOfWeek(dateStr)] || '';
}

export function getEnglishDayName(dateStr: string): string {
  return ENGLISH_DAYS[getSafeDayOfWeek(dateStr)] || '';
}

export function getPrevDateStr(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const dt = new Date(Date.UTC(y, m - 1, d - 1, 12, 0, 0));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function buildDutyTimeWindows(resolved?: {
  morningStart?: string;
  morningEnd?: string;
  rosterMorningStart?: string;
  rosterMorningEnd?: string;
  morningOnTimeLimitMinutes?: number;
  morningEarlyLeaveLimitMinutes?: number;
  eveningStart?: string;
  eveningEnd?: string;
  nightStart?: string;
  nightEnd?: string;
} | null): DutyTimeWindows {
  if (!resolved) return DEFAULT_DUTY_WINDOWS;
  const morningStart = resolved.morningStart || '08:00';
  const morningEnd = resolved.morningEnd || '15:00';
  const rosterMorningStart = resolved.rosterMorningStart || '08:30';
  const rosterMorningEnd =
    resolved.rosterMorningEnd ||
    (typeof resolved.morningEarlyLeaveLimitMinutes === 'number'
      ? minutesToHHMM(resolved.morningEarlyLeaveLimitMinutes)
      : '14:30');
  const fixedMorningGraceStart =
    typeof resolved.morningOnTimeLimitMinutes === 'number'
      ? minutesToHHMM(resolved.morningOnTimeLimitMinutes)
      : '08:30';
  return {
    rosterMorningStart,
    rosterMorningEnd,
    fixedMorningStart: morningStart,
    fixedMorningEnd: morningEnd,
    fixedMorningGraceStart,
    fixedMorningGraceEnd: rosterMorningEnd,
    eveningStart: resolved.eveningStart || '14:30',
    eveningEnd: resolved.eveningEnd || '20:00',
    nightStart: resolved.nightStart || '20:00',
    nightEnd: resolved.nightEnd || '08:00',
  };
}

export function isForbiddenNightSecondHalf(timeStr: string | null | undefined, nightEnd: string = '08:00'): boolean {
  if (!timeStr) return false;
  const mins = timeToMinutes(timeStr);
  const nightEndMins = timeToMinutes(nightEnd);
  return mins >= 0 && mins < nightEndMins;
}

export function evaluateTimeOffScheduleForDate(params: {
  dateStr: string;
  todayStr: string;
  nowClock: string;
  isRosterSchedule: boolean;
  isSpecialSchedule?: boolean;
  todayScheduleDay?: ScheduleDayInput | null;
  prevScheduleDay?: ScheduleDayInput | null;
  holidayName?: string | null;
  weekendDays?: string[];
  windows?: DutyTimeWindows;
}): TimeOffScheduleEvaluation {
  const {
    dateStr,
    todayStr,
    nowClock,
    isRosterSchedule,
    isSpecialSchedule = false,
    todayScheduleDay,
    prevScheduleDay,
    holidayName = null,
    weekendDays = ['Friday', 'Saturday'],
    windows = DEFAULT_DUTY_WINDOWS,
  } = params;

  const dayNameAr = getArabicDayName(dateStr);
  const dayNameEng = getEnglishDayName(dateStr);
  const isToday = dateStr === todayStr;
  const nowMins = timeToMinutes(nowClock);

  if (!isRosterSchedule) {
    if (holidayName) {
      return {
        dateStr,
        dayNameAr,
        isRosterSchedule: false,
        canRequest: false,
        isHolidayOrWeekend: true,
        isRestDay: false,
        connectedFromPrevNight: false,
        isCurrentlyOnDuty: false,
        scheduleSummary: `عطلة رسمية (${holidayName})`,
        dayBlockedReason: `تاريخ الإجازة (${dayNameAr}) يصادف عطلة رسمية (${holidayName}) ولا يمكن طلب إجازة زمنية فيه.`,
        blocks: [],
      };
    }

    if (weekendDays.includes(dayNameEng)) {
      return {
        dateStr,
        dayNameAr,
        isRosterSchedule: false,
        canRequest: false,
        isHolidayOrWeekend: true,
        isRestDay: false,
        connectedFromPrevNight: false,
        isCurrentlyOnDuty: false,
        scheduleSummary: `عطلة نهاية الأسبوع (${dayNameAr})`,
        dayBlockedReason: `تاريخ الإجازة (${dayNameAr}) يقع في أيام العطلة الأسبوعية الرسمية (الجمعة والسبت).`,
        blocks: [],
      };
    }

    if (todayScheduleDay?.is_rest_day) {
      return {
        dateStr,
        dayNameAr,
        isRosterSchedule: false,
        canRequest: false,
        isHolidayOrWeekend: false,
        isRestDay: true,
        connectedFromPrevNight: false,
        isCurrentlyOnDuty: false,
        scheduleSummary: 'يوم استراحة مجدول',
        dayBlockedReason: 'اليوم المحدد هو يوم استراحة في جدول دوامك.',
        blocks: [],
      };
    }

    const start = isSpecialSchedule && todayScheduleDay?.start_time
      ? todayScheduleDay.start_time.substring(0, 5)
      : windows.fixedMorningStart;
    const end = isSpecialSchedule && todayScheduleDay?.end_time
      ? todayScheduleDay.end_time.substring(0, 5)
      : windows.fixedMorningEnd;

    const onDuty = isToday && nowMins >= timeToMinutes(start) && nowMins < timeToMinutes(end);
    const block: ConnectedShiftBlock = {
      key: 'fixed',
      label: isSpecialSchedule ? `دوام خاص (${start} - ${end})` : `دوام صباحي (${start} - ${end})`,
      start,
      end,
      crossesMidnight: false,
      includesNight: false,
      connectedFromPrevNight: false,
      allowStart: true,
      allowMid: true,
      allowEnd: true,
      startDisabledReason: null,
      endDisabledReason: null,
      containsTime: () => true,
    };

    return {
      dateStr,
      dayNameAr,
      isRosterSchedule: false,
      canRequest: true,
      isHolidayOrWeekend: false,
      isRestDay: false,
      connectedFromPrevNight: false,
      isCurrentlyOnDuty: onDuty,
      scheduleSummary: block.label,
      dayBlockedReason: null,
      blocks: [block],
    };
  }

  const hasMorning = Boolean(todayScheduleDay && !todayScheduleDay.is_rest_day && todayScheduleDay.is_morning);
  const hasEvening = Boolean(todayScheduleDay && !todayScheduleDay.is_rest_day && todayScheduleDay.is_evening);
  const hasNight = Boolean(todayScheduleDay && !todayScheduleDay.is_rest_day && todayScheduleDay.is_night);
  const hasAnyShift = hasMorning || hasEvening || hasNight;
  const prevHadNight = Boolean(prevScheduleDay && !prevScheduleDay.is_rest_day && prevScheduleDay.is_night);
  const nightEndMins = timeToMinutes(windows.nightEnd);

  if (!hasAnyShift) {
    if (prevHadNight) {
      return {
        dateStr,
        dayNameAr,
        isRosterSchedule: true,
        canRequest: false,
        isHolidayOrWeekend: false,
        isRestDay: true,
        connectedFromPrevNight: false,
        isCurrentlyOnDuty: isToday && nowMins < nightEndMins,
        scheduleSummary: `استكمال خفر الأمس (حتى ${windows.nightEnd}) ثم استراحة`,
        dayBlockedReason: `اليوم (${dayNameAr}) استراحة بعد انتهاء خفر الأمس عند ${windows.nightEnd} — ولا تُمنح زمنية في النصف الثاني للخفر (00:00 إلى ${windows.nightEnd}).`,
        blocks: [],
      };
    }

    return {
      dateStr,
      dayNameAr,
      isRosterSchedule: true,
      canRequest: false,
      isHolidayOrWeekend: false,
      isRestDay: true,
      connectedFromPrevNight: false,
      isCurrentlyOnDuty: false,
      scheduleSummary: `استراحة مناوب (تعويضية — ${dayNameAr})`,
      dayBlockedReason: `اليوم المحدد (${dayNameAr}) هو يوم استراحة في جدول مناوبتك ولا يتطلب إجازة زمنية.`,
      blocks: [],
    };
  }
  const connectedFromPrevNight = prevHadNight && hasMorning;
  const prevNightPrefix = connectedFromPrevNight ? `امتداد خفر الأمس (حتى ${windows.rosterMorningStart}) + ` : '';
  const connectedStartReason = connectedFromPrevNight
    ? `مقفل: بداية الشفت الصباحي (${windows.rosterMorningStart}) متصلة بنهاية خفر الأمس (${windows.nightEnd})`
    : null;
  const nightEndReason = `مقفل: نهاية الشفت تقع في النصف الثاني للخفر (00:00–${windows.nightEnd}) المحظور مغادرة المقر فيه`;

  const blocks: ConnectedShiftBlock[] = [];

  if (hasMorning && hasEvening && hasNight) {
    blocks.push({
      key: 'full_day',
      label: `${prevNightPrefix}صباحي + مسائي + خفر (${windows.rosterMorningStart} - ${windows.nightEnd})`,
      start: windows.rosterMorningStart,
      end: windows.nightEnd,
      crossesMidnight: true,
      includesNight: true,
      connectedFromPrevNight,
      allowStart: !connectedFromPrevNight,
      allowMid: false,
      allowEnd: false,
      startDisabledReason: connectedStartReason,
      endDisabledReason: nightEndReason,
      containsTime: () => true,
    });
  } else if (hasMorning && hasEvening && !hasNight) {
    blocks.push({
      key: 'morning_evening',
      label: `${prevNightPrefix}مناوبة متصلة: صباحي + مسائي (${windows.rosterMorningStart} - ${windows.eveningEnd})`,
      start: windows.rosterMorningStart,
      end: windows.eveningEnd,
      crossesMidnight: false,
      includesNight: false,
      connectedFromPrevNight,
      allowStart: !connectedFromPrevNight,
      allowMid: false,
      allowEnd: true,
      startDisabledReason: connectedStartReason,
      endDisabledReason: null,
      containsTime: (t) => t >= '06:00:00' && t < '20:30:00',
    });
  } else if (!hasMorning && hasEvening && hasNight) {
    blocks.push({
      key: 'evening_night',
      label: `مناوبة متصلة: مسائي + خفر (${windows.eveningStart} - ${windows.nightEnd})`,
      start: windows.eveningStart,
      end: windows.nightEnd,
      crossesMidnight: true,
      includesNight: true,
      connectedFromPrevNight: false,
      allowStart: true,
      allowMid: false,
      allowEnd: false,
      startDisabledReason: null,
      endDisabledReason: nightEndReason,
      containsTime: (t) => t >= '13:00:00' || t < '08:00:00',
    });
  } else if (hasMorning && !hasEvening && hasNight) {
    blocks.push({
      key: 'morning',
      label: `${prevNightPrefix}الشفت الصباحي (${windows.rosterMorningStart} - ${windows.rosterMorningEnd})`,
      start: windows.rosterMorningStart,
      end: windows.rosterMorningEnd,
      crossesMidnight: false,
      includesNight: false,
      connectedFromPrevNight,
      allowStart: !connectedFromPrevNight,
      allowMid: false,
      allowEnd: true,
      startDisabledReason: connectedStartReason,
      endDisabledReason: null,
      containsTime: (t) => t >= '06:00:00' && t < '15:30:00',
    });
    blocks.push({
      key: 'night',
      label: `شفت الخفر الليلي (${windows.nightStart} - ${windows.nightEnd})`,
      start: windows.nightStart,
      end: windows.nightEnd,
      crossesMidnight: true,
      includesNight: true,
      connectedFromPrevNight: false,
      allowStart: true,
      allowMid: false,
      allowEnd: false,
      startDisabledReason: null,
      endDisabledReason: nightEndReason,
      containsTime: (t) => t >= '19:00:00' || t < '08:00:00',
    });
  } else if (hasMorning) {
    blocks.push({
      key: 'morning',
      label: `${prevNightPrefix}الشفت الصباحي (${windows.rosterMorningStart} - ${windows.rosterMorningEnd})`,
      start: windows.rosterMorningStart,
      end: windows.rosterMorningEnd,
      crossesMidnight: false,
      includesNight: false,
      connectedFromPrevNight,
      allowStart: !connectedFromPrevNight,
      allowMid: false,
      allowEnd: true,
      startDisabledReason: connectedStartReason,
      endDisabledReason: null,
      containsTime: (t) => t >= '06:00:00' && t < '15:30:00',
    });
  } else if (hasEvening) {
    blocks.push({
      key: 'evening',
      label: `الشفت المسائي (${windows.eveningStart} - ${windows.eveningEnd})`,
      start: windows.eveningStart,
      end: windows.eveningEnd,
      crossesMidnight: false,
      includesNight: false,
      connectedFromPrevNight: false,
      allowStart: true,
      allowMid: false,
      allowEnd: true,
      startDisabledReason: null,
      endDisabledReason: null,
      containsTime: (t) => t >= '13:00:00' && t < '20:30:00',
    });
  } else if (hasNight) {
    blocks.push({
      key: 'night',
      label: `شفت الخفر الليلي (${windows.nightStart} - ${windows.nightEnd})`,
      start: windows.nightStart,
      end: windows.nightEnd,
      crossesMidnight: true,
      includesNight: true,
      connectedFromPrevNight: false,
      allowStart: true,
      allowMid: false,
      allowEnd: false,
      startDisabledReason: null,
      endDisabledReason: nightEndReason,
      containsTime: (t) => t >= '19:00:00' || t < '08:00:00',
    });
  }


  const anyActionAllowed = blocks.some((b) => b.allowStart || b.allowEnd);

  let isCurrentlyOnDuty = false;
  if (isToday) {
    if (prevHadNight && nowMins < nightEndMins) {
      isCurrentlyOnDuty = true;
    } else {
      isCurrentlyOnDuty = blocks.some((b) => {
        const sM = timeToMinutes(b.start);
        const eM = timeToMinutes(b.end);
        if (b.crossesMidnight || eM <= sM) {
          return nowMins >= sM;
        }
        if (b.connectedFromPrevNight) {
          return nowMins < eM;
        }
        return nowMins >= sM && nowMins < eM;
      });
    }
  }

  const scheduleSummary = blocks.map((b) => b.label).join(' | ');
  const dayBlockedReason = anyActionAllowed
    ? null
    : connectedFromPrevNight
      ? 'لا تتوفر فترة مسموحة للإجازة الزمنية اليوم لأن بداية الشفت الصباحي متصلة بخفر الأمس ونهاية المناوبة تنتهي بالخفر الليلي.'
      : 'لا تتوفر فترة مسموحة للإجازة الزمنية في هذا الشفت.';

  return {
    dateStr,
    dayNameAr,
    isRosterSchedule: true,
    canRequest: anyActionAllowed,
    isHolidayOrWeekend: false,
    isRestDay: false,
    connectedFromPrevNight,
    isCurrentlyOnDuty,
    scheduleSummary,
    dayBlockedReason,
    blocks,
  };
}
