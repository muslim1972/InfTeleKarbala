/**
 * shiftScheduleUtils.ts
 * دوال نقية لحساب وتزحيف ساعات الدوام وأوقات البصمة بالكامل (صباحي / مسائي / خفر)
 * عند وجود أمر تعديل ساعات الدوام المؤقت الساري على تاريخ محدد.
 * النواة المعمارية: FE-ATT-01
 */

export interface EffectiveWorkHours {
  id?: string;
  governorate?: string;
  start_date: string;
  end_date: string;
  morning_start: string; // HH:mm or HH:mm:ss
  morning_end: string;
  evening_start: string;
  evening_end: string;
  night_start: string;
  night_end: string;
  book_number?: string;
  book_date?: string;
  issuing_entity?: string;
}

export interface ResolvedDutyWindows {
  isOverridden: boolean;
  morningStart: string;           // HH:mm (مثال: 08:00)
  morningEnd: string;             // HH:mm (مثال: 15:00)
  morningStartMinutes: number;    // دقائق بداية الصباحي
  morningOnTimeLimitMinutes: number; // البداية + 30د (حد التأخير الصباحي، مثال: 08:30)
  morningEarlyPunchMinMinutes: number; // أقل وقت مسموح لبصمة الصباحي (البداية - 120د، مثال: 06:00)
  morningCheckInWindowStartMinutes: number; // بداية استقبال الصباحي (البداية - 30د، مثال: 07:30)
  morningEarlyLeaveLimitMinutes: number; // النهاية - 30د للدوام الصباحي (حد الانصراف المبكر، مثال: 14:30)
  morningEndMinutes: number;      // نهاية الصباحي الكاملة (مثال: 15:00)
  morningCheckoutMaxMinutes: number; // نهاية نافذة قبول الانصراف (+15د، مثال: 15:15)
  morningBridgeStartMinutes: number; // بداية نافذة الجسر بين الصباحي والمسائي
  morningBridgeEndMinutes: number;   // نهاية نافذة الجسر بين الصباحي والمسائي
  rosterMorningStart: string;        // HH:mm بداية شفت الصباحي للمناوبين (08:30 بدون سماحية)
  rosterMorningEnd: string;          // HH:mm نهاية شفت الصباحي للمناوبين (14:30 بدون سماحية)
  rosterMorningStartMinutes: number; // دقائق بداية صباحي المناوبين (510 = 08:30)
  rosterMorningEndMinutes: number;   // دقائق نهاية صباحي المناوبين (870 = 14:30)
  eveningStart: string;           // HH:mm (مثال: 14:30)
  eveningEnd: string;             // HH:mm (مثال: 20:00)
  eveningStartMinutes: number;
  eveningEndMinutes: number;
  eveningCheckoutStartMinutes: number; // النهاية - 15د
  eveningCheckoutEndMinutes: number;   // النهاية + 90د
  nightStart: string;             // HH:mm (مثال: 20:00)
  nightEnd: string;               // HH:mm (مثال: 08:00 في اليوم التالي)
  nightStartMinutes: number;
  nightEndMinutes: number;
  nightHandoverStartMinutes: number;   // نهاية الخفر - 90د (مثال: 06:30)
  nightCheckoutStartMinutes: number;   // نهاية الخفر - 30د (مثال: 07:30)
  nightCheckoutEndMinutes: number;     // نهاية الخفر + 120د (مثال: 10:00)
}

export function parseTimeToMinutes(timeStr?: string | null, fallbackMinutes: number = 0): number {
  if (!timeStr) return fallbackMinutes;
  const parts = String(timeStr).trim().split(':');
  if (parts.length < 2) return fallbackMinutes;
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  if (isNaN(h) || isNaN(m)) return fallbackMinutes;
  return h * 60 + m;
}

export function normalizeHHMM(timeStr?: string | null, fallback: string = '08:00'): string {
  if (!timeStr) return fallback;
  const parts = String(timeStr).trim().split(':');
  if (parts.length < 2) return fallback;
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  if (isNaN(h) || isNaN(m)) return fallback;
  return `${String(Math.max(0, Math.min(23, h))).padStart(2, '0')}:${String(Math.max(0, Math.min(59, m))).padStart(2, '0')}`;
}

export function minutesToHHMM(totalMinutes: number): string {
  const norm = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const h = Math.floor(norm / 60);
  const m = norm % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function minutesToHHMMSS(totalMinutes: number): string {
  return `${minutesToHHMM(totalMinutes)}:00`;
}

export interface GeneralShiftTemplates {
  fixedMorningStart: string;  // الصباحي الافتراضي (مثال: 08:00)
  fixedMorningEnd: string;    // الصباحي الافتراضي (مثال: 15:00)
  fixedMorningGrace: number;  // فترة السماح للصباحي الافتراضي (مثال: 30)
  rosterMorningStart: string; // صباحي مناوب (مثال: 08:30)
  rosterMorningEnd: string;   // صباحي مناوب (مثال: 14:30)
  eveningStart: string;       // مسائي مناوبين (مثال: 14:30)
  eveningEnd: string;         // مسائي مناوبين (مثال: 20:00)
  nightStart: string;         // الخفر (مثال: 20:00)
  nightEnd: string;           // الخفر (مثال: 08:00)
}

export const DEFAULT_GENERAL_SHIFT_TEMPLATES: GeneralShiftTemplates = {
  fixedMorningStart: '08:00',
  fixedMorningEnd: '15:00',
  fixedMorningGrace: 30,
  rosterMorningStart: '08:30',
  rosterMorningEnd: '14:30',
  eveningStart: '14:30',
  eveningEnd: '20:00',
  nightStart: '20:00',
  nightEnd: '08:00',
};

/**
 * استخراج أوقات القوالب العامة الأربعة (الصباحي الافتراضي، صباحي مناوب، مسائي مناوبين، الخفر)
 * من جدول work_schedules كـ «مصدر حقيقة وحيد» لكل الشاشات والمحركات.
 */
export function extractGeneralShiftTemplates(schedules?: any[] | null): GeneralShiftTemplates {
  const result: GeneralShiftTemplates = { ...DEFAULT_GENERAL_SHIFT_TEMPLATES };
  if (!Array.isArray(schedules) || schedules.length === 0) return result;

  const generalOnly = schedules.filter(
    (s) =>
      s &&
      s.type !== 'roster' &&
      s.type !== 'special' &&
      !s.employee_id &&
      !String(s.name || '').includes('دوام خاص')
  );

  for (const sch of generalOnly) {
    const nameLower = String(sch.name || '').toLowerCase();
    const days: any[] = Array.isArray(sch.days) ? sch.days : [];
    const firstWorkDay = days.find((d) => d && !d.is_rest_day && d.start_time && d.end_time) || days.find((d) => d && !d.is_rest_day);
    if (!firstWorkDay) continue;

    const startHHMM = normalizeHHMM(firstWorkDay.start_time, '');
    const endHHMM = normalizeHHMM(firstWorkDay.end_time, '');
    if (!startHHMM || !endHHMM) continue;

    const graceMins = typeof sch.grace_period_minutes === 'number' ? sch.grace_period_minutes : 0;
    const isNight =
      nameLower.includes('خفر') ||
      days.some((d) => d?.is_night || String(d?.start_time || '').startsWith('20'));
    const isEvening =
      !isNight &&
      (nameLower.includes('مسائي') ||
        days.some((d) => d?.is_evening || String(d?.start_time || '').startsWith('14')));
    const isRosterMorning =
      !isNight &&
      !isEvening &&
      !sch.is_default &&
      (nameLower.includes('مناوب') || graceMins === 0);

    if (isNight) {
      result.nightStart = startHHMM;
      result.nightEnd = endHHMM;
    } else if (isEvening) {
      result.eveningStart = startHHMM;
      result.eveningEnd = endHHMM;
    } else if (isRosterMorning) {
      result.rosterMorningStart = startHHMM;
      result.rosterMorningEnd = endHHMM;
    } else if (sch.is_default) {
      result.fixedMorningStart = startHHMM;
      result.fixedMorningEnd = endHHMM;
      result.fixedMorningGrace = graceMins;
    }
  }

  return result;
}

/**
 * حساب وقت البداية والنهاية ليوم مناوبة بناءً على الشفتات المفعّلة والقوالب العامة الحية.
 */
export function computeRosterDayTimeRange(
  flags: { is_morning?: boolean; is_evening?: boolean; is_night?: boolean; is_rest_day?: boolean },
  templates: GeneralShiftTemplates = DEFAULT_GENERAL_SHIFT_TEMPLATES
): { start_time: string | null; end_time: string | null } {
  if (flags.is_rest_day || (!flags.is_morning && !flags.is_evening && !flags.is_night)) {
    return { start_time: null, end_time: null };
  }
  if (flags.is_morning && flags.is_evening && flags.is_night) {
    return { start_time: templates.rosterMorningStart, end_time: templates.nightEnd };
  }
  if (flags.is_morning && flags.is_evening) {
    return { start_time: templates.rosterMorningStart, end_time: templates.eveningEnd };
  }
  if (flags.is_evening && flags.is_night) {
    return { start_time: templates.eveningStart, end_time: templates.nightEnd };
  }
  if (flags.is_morning && flags.is_night) {
    return { start_time: templates.rosterMorningStart, end_time: templates.nightEnd };
  }
  if (flags.is_morning) {
    return { start_time: templates.rosterMorningStart, end_time: templates.rosterMorningEnd };
  }
  if (flags.is_evening) {
    return { start_time: templates.eveningStart, end_time: templates.eveningEnd };
  }
  if (flags.is_night) {
    return { start_time: templates.nightStart, end_time: templates.nightEnd };
  }
  return { start_time: null, end_time: null };
}

/**
 * استخراج كافة نوافذ وحدود الدوام والبصمة المزحفة لليوم بناءً على الأمر المؤقت إن وجد،
 * أو القوالب العامة المعتمدة في جداول العمل (work_schedules) عند عدم وجود أمر.
 */
export function resolveEffectiveDutyWindows(
  override?: EffectiveWorkHours | null,
  templates?: GeneralShiftTemplates | null
): ResolvedDutyWindows {
  const tpl = templates || DEFAULT_GENERAL_SHIFT_TEMPLATES;
  const morningStart = normalizeHHMM(override?.morning_start, tpl.fixedMorningStart);
  const morningEnd = normalizeHHMM(override?.morning_end, tpl.fixedMorningEnd);
  const eveningStart = normalizeHHMM(override?.evening_start, tpl.eveningStart);
  const eveningEnd = normalizeHHMM(override?.evening_end, tpl.eveningEnd);
  const nightStart = normalizeHHMM(override?.night_start, tpl.nightStart);
  const nightEnd = normalizeHHMM(override?.night_end, tpl.nightEnd);

  const morningStartMinutes = parseTimeToMinutes(morningStart, 8 * 60);
  const morningEndMinutes = parseTimeToMinutes(morningEnd, 15 * 60);
  const eveningStartMinutes = parseTimeToMinutes(eveningStart, 14 * 60 + 30);
  const eveningEndMinutes = parseTimeToMinutes(eveningEnd, 20 * 60);
  const nightStartMinutes = parseTimeToMinutes(nightStart, 20 * 60);
  const nightEndMinutes = parseTimeToMinutes(nightEnd, 8 * 60);

  // الصباحي الثابت يتزحف مع السماحية المعتمدة: (+30د بداية) و(-30د نهاية)
  const fixedGrace = tpl.fixedMorningGrace ?? 30;
  const morningOnTimeLimitMinutes = morningStartMinutes + fixedGrace;
  const morningEarlyPunchMinMinutes = Math.max(0, morningStartMinutes - 120);
  const morningCheckInWindowStartMinutes = Math.max(0, morningStartMinutes - 30);
  const morningEarlyLeaveLimitMinutes = Math.max(morningStartMinutes, morningEndMinutes - 30);
  const morningCheckoutMaxMinutes = morningEndMinutes + 15;

  // نافذة الجسر بين الصباحي والمسائي تتبع نهاية الصباحي المزحفة (+15د عن النهاية، تبدأ من نهاية السماح)
  const morningBridgeStartMinutes = morningEarlyLeaveLimitMinutes;
  const morningBridgeEndMinutes = Math.max(morningEndMinutes + 30, eveningStartMinutes + 60);

  // شفت الصباحي للمناوبين: يُقرأ من قالب «صباحي مناوب» في جداول العمل (08:30 إلى 14:30 بدون سماحية)،
  // ويتزحف تلقائياً عند وجود أمر تعديل مؤقت لساعات الدوام.
  const rosterMorningStartMinutes = override
    ? morningStartMinutes + 30
    : parseTimeToMinutes(tpl.rosterMorningStart, 8 * 60 + 30);
  const rosterMorningEndMinutes = override
    ? Math.max(rosterMorningStartMinutes, morningEndMinutes - 30)
    : parseTimeToMinutes(tpl.rosterMorningEnd, 14 * 60 + 30);
  const rosterMorningStart = minutesToHHMM(rosterMorningStartMinutes);
  const rosterMorningEnd = minutesToHHMM(rosterMorningEndMinutes);

  return {
    isOverridden: Boolean(override),
    morningStart,
    morningEnd,
    morningStartMinutes,
    morningOnTimeLimitMinutes,
    morningEarlyPunchMinMinutes,
    morningCheckInWindowStartMinutes,
    morningEarlyLeaveLimitMinutes,
    morningEndMinutes,
    morningCheckoutMaxMinutes,
    morningBridgeStartMinutes,
    morningBridgeEndMinutes,
    rosterMorningStart,
    rosterMorningEnd,
    rosterMorningStartMinutes,
    rosterMorningEndMinutes,
    eveningStart,
    eveningEnd,
    eveningStartMinutes,
    eveningEndMinutes,
    eveningCheckoutStartMinutes: Math.max(0, eveningEndMinutes - 15),
    eveningCheckoutEndMinutes: eveningEndMinutes + 90,
    nightStart,
    nightEnd,
    nightStartMinutes,
    nightEndMinutes,
    nightHandoverStartMinutes: Math.max(0, nightEndMinutes - 90),
    nightCheckoutStartMinutes: Math.max(0, nightEndMinutes - 30),
    nightCheckoutEndMinutes: nightEndMinutes + 120,
  };
}

/** D204. Exact approved boundaries take priority over inferred duration. */
export function morningLeaveLimits(w: Pick<ResolvedDutyWindows,"morningStartMinutes"|"morningEndMinutes"|"morningOnTimeLimitMinutes"|"morningEarlyLeaveLimitMinutes">, leaves: readonly {
  leave_type: string; status: string; time_off_subtype?: string|null;
  time_duration_minutes?: number|null; leave_start_time?: string|null; leave_end_time?: string|null;
}[]) {
  let arrival = w.morningOnTimeLimitMinutes, departure = w.morningEarlyLeaveLimitMinutes;
  for (const l of leaves) {
    if (l.status !== 'approved' || !['time_off','time_leave'].includes(l.leave_type)) continue;
    const duration = Math.max(0,l.time_duration_minutes || 0);
    const from = parseTimeToMinutes(l.leave_start_time,-1);
    const until = parseTimeToMinutes(l.leave_end_time,-1);
    if (l.time_off_subtype === 'shift_end') {
      const boundary = from >= 0 ? from : w.morningEarlyLeaveLimitMinutes-duration;
      if (boundary >= w.morningStartMinutes) departure = Math.min(departure,boundary);
    } else if (l.time_off_subtype === 'shift_start' || !l.time_off_subtype) {
      const boundary = until >= 0 ? until : w.morningOnTimeLimitMinutes+duration;
      if (boundary <= w.morningEndMinutes) arrival = Math.max(arrival,boundary);
    }
  }
  return {arrival,departure};
}

/** Keep scheduled hours intact for overtime. Adjust only attendance thresholds. */
export function reportLeaveLimits(start: string, end: string, grace: number, leaves: Parameters<typeof morningLeaveLimits>[1]) {
  const from=parseTimeToMinutes(start);
  const to=parseTimeToMinutes(end);
  return morningLeaveLimits({morningStartMinutes:from,morningEndMinutes:to,
    morningOnTimeLimitMinutes:from+grace,morningEarlyLeaveLimitMinutes:to},leaves);
}

// D262 — أول نصف ساعة لإثبات منتصف الليل. ما قبل نهاية الخفر تسليم مبكر.
export function isNightHandoverMinute(minute: number, windows: ResolvedDutyWindows): boolean {
  return minute > 30 && minute <= windows.nightCheckoutEndMinutes;
}
