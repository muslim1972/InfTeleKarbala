/**
 * timeOffPolicy.ts
 * السياسة النقية (Pure Functions) للإجازات الزمنية للصباحي والخاص — D271
 * بلا اعتماد على React أو Supabase.
 */

export type MorningTimeOffSubtype = 'shift_start' | 'mid_shift' | 'shift_end';

export const MAX_MORNING_TIME_OFF_MINUTES = 120;
export const RETURN_GRACE_MINUTES = 5;

export interface MorningDutyWindowsInput {
  fixedMorningStart: string;       // مثلاً "08:00"
  fixedMorningGraceStart: string;  // مثلاً "08:30"
  fixedMorningEnd: string;         // مثلاً "15:00"
  fixedMorningGraceEnd: string;    // مثلاً "14:30"
}

export const DEFAULT_MORNING_WINDOWS: MorningDutyWindowsInput = {
  fixedMorningStart: '08:00',
  fixedMorningGraceStart: '08:30',
  fixedMorningEnd: '15:00',
  fixedMorningGraceEnd: '14:30',
};

export function timeToMinutes(time: string | null | undefined): number {
  if (!time) return 0;
  const parts = time.trim().split(':');
  if (parts.length < 2) return 0;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

export function formatMinutesToArabic(mins: number): string {
  if (mins <= 0) return '—';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m > 0) return `${h} ساعة و ${m} دقيقة`;
  if (h > 0) return h === 1 ? 'ساعة واحدة' : h === 2 ? 'ساعتان' : `${h} ساعات`;
  return `${m} دقيقة`;
}

export function computeMorningEffectiveTimes(
  subtype: MorningTimeOffSubtype,
  leaveTime: string,
  returnTime: string,
  shiftStart: string,
  shiftEnd: string,
  isSpecialSchedule: boolean,
  dutyWindows: MorningDutyWindowsInput = DEFAULT_MORNING_WINDOWS
): { effectiveLeaveTime: string; effectiveReturnTime: string; durationMinutes: number } {
  const effectiveLeaveTime =
    subtype === 'shift_start'
      ? !isSpecialSchedule && shiftStart === dutyWindows.fixedMorningStart
        ? dutyWindows.fixedMorningGraceStart
        : shiftStart
      : leaveTime;

  const effectiveReturnTime =
    subtype === 'shift_end'
      ? !isSpecialSchedule && shiftEnd === dutyWindows.fixedMorningEnd
        ? dutyWindows.fixedMorningGraceEnd
        : shiftEnd
      : returnTime;

  const diff = timeToMinutes(effectiveReturnTime) - timeToMinutes(effectiveLeaveTime);
  return {
    effectiveLeaveTime,
    effectiveReturnTime,
    durationMinutes: diff > 0 ? diff : 0,
  };
}

export interface ValidateMorningTimeOffInput {
  requestDate: string;
  subtype: MorningTimeOffSubtype;
  effectiveLeaveTime: string;
  effectiveReturnTime: string;
  shiftStart: string;
  shiftEnd: string;
  durationMinutes: number;
  existingMinutes: number;
  dayBlockedReason?: string | null;
  isDirector?: boolean;
}

export interface ValidateMorningTimeOffResult {
  valid: boolean;
  error: string | null;
  exceedsLimit: boolean;
}

export function validateMorningTimeOff(input: ValidateMorningTimeOffInput): ValidateMorningTimeOffResult {
  if (input.isDirector) {
    return {
      valid: false,
      error: 'مدير المديرية معفى كلياً من تبعات البصمة والإجازات الزمنية.',
      exceedsLimit: false,
    };
  }
  if (!input.requestDate) {
    return { valid: false, error: 'يرجى تحديد تاريخ الإجازة أولاً', exceedsLimit: false };
  }
  if (input.dayBlockedReason) {
    return { valid: false, error: input.dayBlockedReason, exceedsLimit: false };
  }
  if (!input.effectiveLeaveTime) {
    return { valid: false, error: 'يرجى تحديد ساعة المغادرة', exceedsLimit: false };
  }
  if (!input.effectiveReturnTime) {
    return { valid: false, error: 'يرجى تحديد ساعة العودة', exceedsLimit: false };
  }

  const l = timeToMinutes(input.effectiveLeaveTime);
  const r = timeToMinutes(input.effectiveReturnTime);
  const s = timeToMinutes(input.shiftStart);
  const e = timeToMinutes(input.shiftEnd);

  if (r <= l) {
    return { valid: false, error: 'ساعة العودة يجب أن تكون بعد ساعة المغادرة', exceedsLimit: false };
  }

  if (input.subtype === 'shift_start') {
    if (r > e) {
      return {
        valid: false,
        error: `ساعة العودة (${input.effectiveReturnTime}) يجب أن تكون ضمن الدوام (حتى ${input.shiftEnd})`,
        exceedsLimit: false,
      };
    }
  } else if (input.subtype === 'shift_end') {
    if (l < s || l >= r) {
      return {
        valid: false,
        error: `ساعة المغادرة (${input.effectiveLeaveTime}) يجب أن تكون ضمن وقت الدوام (${input.shiftStart} إلى ${input.effectiveReturnTime})`,
        exceedsLimit: false,
      };
    }
  } else {
    if (l < s || r > e) {
      return {
        valid: false,
        error: `فترة الزمنية (${input.effectiveLeaveTime} إلى ${input.effectiveReturnTime}) يجب أن تكون داخل وقت الدوام (${input.shiftStart} إلى ${input.shiftEnd})`,
        exceedsLimit: false,
      };
    }
  }

  const cumulative = input.existingMinutes + input.durationMinutes;
  if (input.durationMinutes > MAX_MORNING_TIME_OFF_MINUTES || cumulative > MAX_MORNING_TIME_OFF_MINUTES) {
    return {
      valid: false,
      error: 'لا يمكن أن تتجاوز الزمنيات أو مجموعها في يوم واحد ساعتين. يمكنك تقديم إجازة إذا أردت.',
      exceedsLimit: true,
    };
  }

  return { valid: true, error: null, exceedsLimit: false };
}

export interface ActiveCardCandidate {
  status: string;
  cancellation_status?: string | null;
  start_date: string;
  leave_end_time?: string | null;
}

/** R7: يبقى الطلب ظاهراً أعلى الواجهة ما دام معلقاً أو معتمداً ولم تنقضِ ساعة العودة لليوم. */
export function isActiveTopCardRequest(
  req: ActiveCardCandidate,
  todayStr: string,
  nowMinutes: number
): boolean {
  if (!['pending', 'approved'].includes(req.status)) return false;
  if (req.cancellation_status === 'approved') return false;
  if (req.start_date > todayStr) return true;
  if (req.start_date < todayStr) return false;
  if (req.status === 'pending') return true;
  if (!req.leave_end_time) return true;
  return nowMinutes <= timeToMinutes(req.leave_end_time);
}

export interface MorningTimeLeaveCandidate {
  id: string;
  subtype: string | null;
  status?: string;
  minutes: number;
  startTime?: string | null;
  endTime?: string | null;
  reason?: string | null;
}

export type MorningPunchAction =
  | { kind: 'allow' }
  | {
      kind: 'confirm_shrink_return' | 'confirm_early_exit' | 'confirm_convert_to_mid';
      request: MorningTimeLeaveCandidate;
      title: string;
      message: string;
      endTimeDisplay: string;
      isPending: boolean;
    };

/**
 * تقييم البصمة الحالية للموظف الصباحي/الخاص مقابل طلبات الزمنية اليومية (R9, A3, R22, R23, R31, R32)
 * دون استخدام أي Regex على حقل reason.
 */
export function evaluateMorningPunchAgainstTimeOff(
  nowMinutes: number,
  hasCheckIn: boolean,
  realPunchesCount: number,
  leaves: MorningTimeLeaveCandidate[],
  isRoster = false
): MorningPunchAction {
  const active = leaves.filter(l => l.status === 'approved' || l.status === 'pending');
  if (active.length === 0) return { kind: 'allow' };

  const hhmm = (t?: string | null) => (t ? t.slice(0, 5) : '--:--');

  // 1) قبل بصمة الحضور الأولى: نفحص shift_start فقط
  if (!hasCheckIn) {
    const startLeave = active.find(l => l.subtype === 'shift_start' && l.startTime && l.endTime);
    if (!startLeave) return { kind: 'allow' };
    const s = timeToMinutes(startLeave.startTime);
    const e = timeToMinutes(startLeave.endTime);
    const isPending = startLeave.status === 'pending';

    if (nowMinutes > s && nowMinutes < e) {
      return {
        kind: 'confirm_shrink_return',
        request: startLeave,
        isPending,
        endTimeDisplay: hhmm(startLeave.endTime),
        title: isPending ? 'إجازة زمنية قيد المراجعة' : 'تنبيه الإجازة الزمنية',
        message: isPending
          ? `إجازتك الزمنية غير معتمدة بعد وتنتهي الساعة ${hhmm(startLeave.endTime)}، هل تريد تثبيت البصمة على أي حال؟ (سيتم تقليص وقتها إلى وقت بصمتك ليراها المسؤول بالوقت الحقيقي)`
          : `أنت الآن ضمن فترة الزمنية التي تنتهي الساعة ${hhmm(startLeave.endTime)}. هل تريد تثبيت العودة على أي حال؟ (سيتم تعديل وقت العودة في الطلب إلى وقت بصمتك تلقائياً)`,
      };
    }
    if (nowMinutes <= s) {
      return {
        kind: 'confirm_shrink_return',
        request: startLeave,
        isPending,
        endTimeDisplay: hhmm(startLeave.endTime),
        title: isPending ? 'إجازة زمنية قيد المراجعة' : 'إلغاء تلقائي للإجازة الزمنية',
        message: `لديك إجازة زمنية بداية دوام تبدأ الساعة ${hhmm(startLeave.startTime)}. عند تثبيت حضورك الآن سيُلغى الطلب تلقائياً لعدم الحاجة. هل تريد المتابعة؟`,
      };
    }
    return { kind: 'allow' };
  }

  // 2) بعد بصمة الحضور الأولى: نفحص shift_end و mid_shift
  // عند البصمة الثانية (خروج): realPunchesCount === 1
  if (realPunchesCount === 1) {
    const leave = active.find(l => (l.subtype === 'shift_end' || l.subtype === 'mid_shift') && l.startTime && l.endTime);
    if (!leave) return { kind: 'allow' };
    const s = timeToMinutes(leave.startTime);
    const isPending = leave.status === 'pending';

    if (nowMinutes < s - RETURN_GRACE_MINUTES) {
      return {
        kind: 'confirm_early_exit',
        request: leave,
        isPending,
        endTimeDisplay: hhmm(leave.startTime),
        title: 'تنبيه خروج مبكر قبل الزمنية',
        message: isPending
          ? `إجازتك الزمنية غير معتمدة بعد وتبدأ الساعة ${hhmm(leave.startTime)}. هل تريد تثبيت الخروج الآن على أي حال؟`
          : `الوقت الآن قبل بداية الزمنية المقررة (${hhmm(leave.startTime)}) بأكثر من 5 دقائق. هل تريد تثبيت البصمة على أي حال؟ (قد يفتح ذلك استيضاحاً إدارياً)`,
      };
    }
    return { kind: 'allow' };
  }

  // المناوب: بصمات الإثبات الوسطى مشروعة، والعودة تُنهي الزمنية عندها ولا تحوّلها إلى وسط الدوام
  if (isRoster) return { kind: 'allow' };

  // عند البصمة الثالثة فأكثر (عودة أثناء فترة نهاية الدوام أو وسط الدوام)
  if (realPunchesCount >= 2) {
    const endLeave = active.find(l => l.subtype === 'shift_end' && l.startTime && l.endTime);
    if (endLeave) {
      const s = timeToMinutes(endLeave.startTime);
      const e = timeToMinutes(endLeave.endTime);
      if (nowMinutes > s && nowMinutes < e) {
        return {
          kind: 'confirm_convert_to_mid',
          request: endLeave,
          isPending: endLeave.status === 'pending',
          endTimeDisplay: hhmm(endLeave.endTime),
          title: 'العودة قبل نهاية الدوام',
          message: `لديك زمنية نهاية دوام تنتهي الساعة ${hhmm(endLeave.endTime)}. إذا ثبتت البصمة الآن سيتم تحويل الزمنية تلقائياً إلى «وسط الدوام» وحساب المدة حتى هذه اللحظة. هل تريد المتابعة؟`,
        };
      }
    }

    const midLeave = active.find(l => l.subtype === 'mid_shift' && l.startTime && l.endTime);
    if (midLeave) {
      const s = timeToMinutes(midLeave.startTime);
      const e = timeToMinutes(midLeave.endTime);
      if (nowMinutes > s && nowMinutes < e) {
        return {
          kind: 'confirm_shrink_return',
          request: midLeave,
          isPending: midLeave.status === 'pending',
          endTimeDisplay: hhmm(midLeave.endTime),
          title: 'تثبيت العودة من الزمنية',
          message: `أنت الآن ضمن فترة الزمنية التي تنتهي الساعة ${hhmm(midLeave.endTime)}. هل تريد تثبيت العودة على أي حال؟ (سيتم تقليص وقت العودة تلقائياً لوقت بصمتك)`,
        };
      }
    }
  }

  return { kind: 'allow' };
}
