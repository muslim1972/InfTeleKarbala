/**
 * rosterAttendanceEngine.ts
 * المحرك الحتمي الصافي لحساب وتقييم بصمات وحضور موظفي المناوبات (Roster)
 * مديرية اتصالات كربلاء — إطار عمل B.R.I.C.K (ATT-04)
 * 
 * القواعد الصارمة المطبقة:
 * 1. عزل معماري نقي 100% عن محرك الموظف الصباحي الثابت.
 * 2. تشخيصي بحت: صفر إجازات تلقائية، صفر زمنيات تلقائية، صفر تعديلات تخريبية.
 * 3. حماية خانة الانصراف النهائي (Slot 6): نبضات التواجد البينية داخل الشفت لا تقفل الشفت.
 * 4. إدارة الخانات الست وقاعدة البصمة 7 وما بعدها (استبدال السادسة مع توثيق الأرشيف وتنبيه PDF).
 * 5. شرط بصمتي الجسر عند منتصف الليل: إثبات حضور إن وُجدتا، وطباعة بديل افتراضي أحمر مع إشعار المشرف للكاميرات إن فُقدتا.
 * 6. حظر الإجازة الزمنية الوسطية للمناوب، وحصرها بـ shift_start و shift_end فقط.
 * 7. أوزان الشفتات: صباحي=1، مسائي=1، خفر=2، مسائي+خفر=3 أيام.
 */

import { resolveEffectiveDutyWindows, type ResolvedDutyWindows } from '../utils/shiftScheduleUtils';

export type RosterShiftType =
  | 'morning'
  | 'evening'
  | 'night'
  | 'connected_morning_evening'
  | 'connected_evening_night'
  | 'connected_night_morning'
  | 'connected_night_evening'
  | 'connected_night_night'
  | 'connected_night_rest'
  | 'rest';

export interface RosterPunch {
  time: string; // ISO String UTC
  location?: string;
  device_id?: string;
  snapshot_url?: string;
  notes?: string;
  verified_by_biometric?: boolean;
  is_virtual?: boolean;
  target_slot?: string;
}

export interface RosterDaySchedule {
  is_morning: boolean;
  is_evening: boolean;
  is_night: boolean;
  is_rest_day: boolean;
}

export interface ApprovedLeaveLite {
  id: string;
  leave_type: string;
  start_date: string;
  end_date?: string;
  leave_start_time?: string;
  leave_end_time?: string;
  time_duration_minutes?: number;
  time_off_subtype?: string;
  status: string;
  reason?: string;
}

export interface RosterEvaluationResult {
  slots: {
    check_in: string | null;
    check_in_location?: string | null;
    check_in_device_id?: string | null;
    check_in_snapshot_url?: string | null;
    check_in_verified_by_biometric?: boolean;

    check_out: string | null;
    check_out_location?: string | null;
    check_out_device_id?: string | null;
    check_out_snapshot_url?: string | null;
    check_out_verified_by_biometric?: boolean;
    check_out_is_virtual?: boolean;

    time_leave_out: string | null;
    time_leave_return: string | null;
    time_leave_out_2: string | null;
    time_leave_return_2: string | null;
  };
  rawPunches: RosterPunch[];
  shiftType: RosterShiftType;
  status: 'present' | 'late' | 'early_leave' | 'absent' | 'on_leave' | 'rest_day';
  notes: string;
  pdfNote?: string;
  hasOverflowPunches: boolean;
  midnightStatus: 'not_applicable' | 'verified' | 'missing_virtual_red' | 'pending';
  supervisorAlert?: string;
}

/**
 * استخراج ساعة ودقيقة بتوقيت بغداد (UTC+3) من نص ISO
 */
export function getBaghdadMinutes(isoTime: string): { hours: number; minutes: number; totalMinutes: number } {
  const d = new Date(isoTime);
  const baghdadHours = (d.getUTCHours() + 3) % 24;
  const mins = d.getUTCMinutes();
  return {
    hours: baghdadHours,
    minutes: mins,
    totalMinutes: baghdadHours * 60 + mins
  };
}

/**
 * تكوين وقت بتوقيت بغداد بتنسيق ISO
 */
export function createBaghdadIso(dateStr: string, hour: number, minute: number, second: number = 0): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const utcMillis = Date.UTC(y, m - 1, d, hour, minute, second, 0) - (3 * 3600 * 1000);
  return new Date(utcMillis).toISOString();
}

/**
 * تحديد نوع شفت اليوم بناءً على جدول المناوبة
 */
export function resolveRosterShiftType(
  schedule: RosterDaySchedule,
  prevDaySchedule?: { is_night: boolean },
  _hasPunches: boolean = false
): RosterShiftType {
  const prevWasNight = Boolean(prevDaySchedule?.is_night);
  const isRest = schedule.is_rest_day || (!schedule.is_morning && !schedule.is_evening && !schedule.is_night);

  if (isRest) {
    // يوم تعويضية يلي خفر الأمس: يستكمل فيه الموظف النصف الثاني من الخفر (00:00 حتى 08:00)
    if (prevWasNight) return 'connected_night_rest';
    return 'rest';
  }
  // خفر الأمس المتصل بصباحي اليوم (يستمر من 00:00 حتى 14:30)
  if (prevWasNight && schedule.is_morning && !schedule.is_evening && !schedule.is_night) {
    return 'connected_night_morning';
  }
  // خفر الأمس (ينتهي 08:00) + مسائي اليوم (يبدأ 14:30)
  if (prevWasNight && schedule.is_evening && !schedule.is_morning) {
    return 'connected_night_evening';
  }
  // خفر الأمس (ينتهي 08:00) + خفر اليوم (يبدأ 20:00) — يوم ثنائي المرحلة
  if (prevWasNight && schedule.is_night && !schedule.is_morning && !schedule.is_evening) {
    return 'connected_night_night';
  }
  if (schedule.is_morning && schedule.is_evening && !schedule.is_night) {
    return 'connected_morning_evening';
  }
  if (schedule.is_evening && schedule.is_night) {
    return 'connected_evening_night';
  }
  if (schedule.is_morning && schedule.is_night) {
    return 'connected_evening_night';
  }
  if (schedule.is_night && !schedule.is_evening && !schedule.is_morning) {
    return 'night';
  }
  if (schedule.is_evening && !schedule.is_night && !schedule.is_morning) {
    return 'evening';
  }
  if (schedule.is_morning && !schedule.is_evening && !schedule.is_night) {
    return 'morning';
  }
  return 'connected_evening_night';
}

/**
 * بناء خانات العرض الست لبصمات أيام الاستراحة أو الإجازة المعتمدة (للقراءة والعرض الفوري دون تغيير حالة اليوم)
 */
function buildOffDaySlots(rawPunchesInput: RosterPunch[]): {
  slots: RosterEvaluationResult['slots'];
  hasOverflowPunches: boolean;
} {
  const cleanReal = (rawPunchesInput || []).filter(p => !p.is_virtual && !p.notes?.includes('افتراضي'));
  const sorted = [...cleanReal].sort(
    (a, b) => new Date(a.time).getTime() - new Date(b.time).getTime()
  );

  const cooldownMs = 180 * 1000;
  const filtered: RosterPunch[] = [];
  let idx = 0;
  while (idx < sorted.length) {
    let nextIdx = idx + 1;
    while (
      nextIdx < sorted.length &&
      new Date(sorted[nextIdx].time).getTime() - new Date(sorted[nextIdx - 1].time).getTime() <= cooldownMs
    ) {
      nextIdx++;
    }
    filtered.push(sorted[idx]);
    idx = nextIdx;
  }

  const slots: RosterEvaluationResult['slots'] = {
    check_in: null,
    check_in_location: null,
    check_in_device_id: null,
    check_in_snapshot_url: null,
    check_in_verified_by_biometric: false,

    check_out: null,
    check_out_location: null,
    check_out_device_id: null,
    check_out_snapshot_url: null,
    check_out_verified_by_biometric: false,
    check_out_is_virtual: false,

    time_leave_out: null,
    time_leave_return: null,
    time_leave_out_2: null,
    time_leave_return_2: null
  };

  if (filtered.length >= 1) {
    const first = filtered[0];
    slots.check_in = first.time;
    slots.check_in_location = first.location;
    slots.check_in_device_id = first.device_id;
    slots.check_in_snapshot_url = first.snapshot_url;
    slots.check_in_verified_by_biometric = first.verified_by_biometric;
  }

  if (filtered.length >= 2) {
    const last = filtered[filtered.length - 1];
    slots.check_out = last.time;
    slots.check_out_location = last.location;
    slots.check_out_device_id = last.device_id;
    slots.check_out_snapshot_url = last.snapshot_url;
    slots.check_out_verified_by_biometric = last.verified_by_biometric;
  }

  if (filtered.length >= 3) {
    const middle = filtered.slice(1, Math.min(filtered.length - 1, 5));
    if (middle[0]) slots.time_leave_out = middle[0].time;
    if (middle[1]) slots.time_leave_return = middle[1].time;
    if (middle[2]) slots.time_leave_out_2 = middle[2].time;
    if (middle[3]) slots.time_leave_return_2 = middle[3].time;
  }

  return {
    slots,
    hasOverflowPunches: filtered.length > 6
  };
}

/**
 * المحرك الرئيسي لتقييم يوم مناوبة
 */
export function evaluateRosterAttendance(
  rawPunchesInput: RosterPunch[],
  dateStr: string, // YYYY-MM-DD
  schedule: RosterDaySchedule,
  prevDaySchedule: { is_night: boolean } = { is_night: false },
  approvedLeaves: ApprovedLeaveLite[] = [],
  approvedTimeOffs: ApprovedLeaveLite[] = [],
  isEndOfDay: boolean = false,
  windows: ResolvedDutyWindows = resolveEffectiveDutyWindows()
): RosterEvaluationResult {
  const hasAnyRealPunches = (rawPunchesInput || []).some(p => !p.is_virtual && !p.notes?.includes('افتراضي'));
  const shiftType = resolveRosterShiftType(schedule, prevDaySchedule, hasAnyRealPunches);

  // 1. إذا كان يوم استراحة
  if (shiftType === 'rest') {
    const offDay = buildOffDaySlots(rawPunchesInput);
    return {
      slots: offDay.slots,
      rawPunches: rawPunchesInput,
      shiftType: 'rest',
      status: 'rest_day',
      notes: 'استراحة مجدولة (بدون دوام)',
      hasOverflowPunches: offDay.hasOverflowPunches,
      midnightStatus: 'not_applicable'
    };
  }

  // 2. فحص الإجازات الاعتيادية/المرضية المعتمدة
  const coveringLeave = approvedLeaves.find(l => {
    if (l.status !== 'approved') return false;
    if (l.leave_type === 'time_off') return false;
    const start = l.start_date;
    const end = l.end_date || l.start_date;
    return dateStr >= start && dateStr <= end;
  });

  if (coveringLeave) {
    const offDay = buildOffDaySlots(rawPunchesInput);
    return {
      slots: offDay.slots,
      rawPunches: rawPunchesInput,
      shiftType,
      status: 'on_leave',
      notes: `مجاز رسمياً (${coveringLeave.reason || coveringLeave.leave_type})`,
      hasOverflowPunches: offDay.hasOverflowPunches,
      midnightStatus: 'not_applicable'
    };
  }

  // 3. فرز وتنقية البصمات الحقيقية (استبعاد البصمات الافتراضية) وفق مهلة الـ 180 ثانية (3 دقائق)
  const cleanRealPunches = rawPunchesInput.filter(p => !p.is_virtual && !p.notes?.includes('افتراضي'));
  const sortedPunches = [...cleanRealPunches].sort(
    (a, b) => new Date(a.time).getTime() - new Date(b.time).getTime()
  );

  const cooldownMs = 180 * 1000;
  const filteredPunches: RosterPunch[] = [];
  let pIdx = 0;
  while (pIdx < sortedPunches.length) {
    let nextIdx = pIdx + 1;
    while (
      nextIdx < sortedPunches.length &&
      new Date(sortedPunches[nextIdx].time).getTime() - new Date(sortedPunches[nextIdx - 1].time).getTime() <= cooldownMs
    ) {
      nextIdx++;
    }
    // نعتمد البصمة الأولى في نافذة الـ 3 دقائق لمنع التكرار العرضي
    filteredPunches.push(sortedPunches[pIdx]);
    pIdx = nextIdx;
  }

  // 4. النوافذ الزمنية لانصراف الشفت (بتوقيت بغداد بالدقائق 0 - 1440)
  let checkOutWindowStartMins = 0;
  let checkOutWindowEndMins = 0;

  switch (shiftType) {
    case 'morning':
      checkOutWindowStartMins = windows.rosterMorningEndMinutes; // 14:30 فما فوق (صباحي مناوب)
      checkOutWindowEndMins = windows.rosterMorningEndMinutes + 90;
      break;
    case 'evening':
    case 'connected_morning_evening':
      checkOutWindowStartMins = windows.eveningEndMinutes; // 20:00 فما فوق
      checkOutWindowEndMins = windows.eveningCheckoutEndMinutes;
      break;
    case 'connected_night_rest':
      // استكمال خفر الأمس في يوم التعويضية: الخروج صباحاً من 07:30 إلى 09:30
      checkOutWindowStartMins = windows.nightCheckoutStartMinutes;
      checkOutWindowEndMins = windows.nightCheckoutEndMinutes;
      break;
    case 'connected_night_morning':
      // استكمال خفر الأمس المتصل بصباحي اليوم: يستمر الشفت حتى 14:30
      checkOutWindowStartMins = windows.rosterMorningEndMinutes;
      checkOutWindowEndMins = windows.rosterMorningEndMinutes + 90;
      break;
    case 'connected_night_evening':
      // خفر الأمس ينتهي 08:00، ثم يبدأ المسائي 14:30 وينتهي 20:00 (أو يمتد إذا اتصل بخفر)
      checkOutWindowStartMins = schedule.is_night ? 1441 : windows.eveningEndMinutes;
      checkOutWindowEndMins = schedule.is_night ? 1441 : windows.eveningCheckoutEndMinutes;
      break;
    case 'connected_night_night':
      // خفر الأمس ينتهي 08:00، ثم يبدأ خفر اليوم 20:00 ويمتد عبر منتصف الليل إلى الغد
      checkOutWindowStartMins = 1441;
      checkOutWindowEndMins = 1441;
      break;
    case 'night':
    case 'connected_evening_night':
      // شفت اليوم الأول يستمر عبر منتصف الليل إلى اليوم التالي، لذا لا ينتهي في اليوم الأول
      checkOutWindowStartMins = 1441;
      checkOutWindowEndMins = 1441;
      break;
    default:
      checkOutWindowStartMins = windows.eveningEndMinutes;
      checkOutWindowEndMins = windows.eveningCheckoutEndMinutes;
  }

  // 5. فحص الإجازات الزمنية الصالحة (المناوب مسموح له فقط shift_start أو shift_end)
  const validTimeOffs = approvedTimeOffs.filter(
    t => t.time_off_subtype === 'shift_start' || t.time_off_subtype === 'shift_end'
  );
  const startTo = validTimeOffs.find(t => t.time_off_subtype === 'shift_start');
  const endTo = validTimeOffs.find(t => t.time_off_subtype === 'shift_end');

  // 6. توزيع البصمات على الخانات الست
  const slots: RosterEvaluationResult['slots'] = {
    check_in: null,
    check_in_location: null,
    check_in_device_id: null,
    check_in_snapshot_url: null,
    check_in_verified_by_biometric: false,

    check_out: null,
    check_out_location: null,
    check_out_device_id: null,
    check_out_snapshot_url: null,
    check_out_verified_by_biometric: false,
    check_out_is_virtual: false,

    time_leave_out: null,
    time_leave_return: null,
    time_leave_out_2: null,
    time_leave_return_2: null
  };

  const heartbeats: RosterPunch[] = [];
  let midnightVerified = false;
  let hasOverflow = false;

  const isSecondDayContinuation = shiftType === 'connected_night_rest';
  const requiresMidnightBridgeShift = isSecondDayContinuation || shiftType === 'connected_night_morning';
  let morningHandoverEarlyNote = '';

  if (filteredPunches.length > 0) {
    if (shiftType === 'connected_night_evening') {
      // فصل بصمات تسليم خفر الأمس (قبل 11:00 صباحاً) عن بصمات الشفت المسائي الجديد (11:00 فما فوق) لتقييم الدوام،
      // مع تسكين الخانات الست بالترتيب الزمني التصاعدي الصارم لليوم (00:00..23:59) حتى لا تتلخبط الخانات في الجدول!
      const morningPunches = filteredPunches.filter(p => getBaghdadMinutes(p.time).totalMinutes < 11 * 60);
      const eveningPunches = filteredPunches.filter(p => getBaghdadMinutes(p.time).totalMinutes >= 11 * 60);

      for (const mp of morningPunches) {
        const { hours, minutes } = getBaghdadMinutes(mp.time);
        if (hours === 0 && minutes <= 30) midnightVerified = true;
      }
      for (const ep of eveningPunches) {
        const { hours, minutes } = getBaghdadMinutes(ep.time);
        if (hours === 23 && minutes >= 30) midnightVerified = true;
      }

      if (morningPunches.length > 0) {
        const hasValidNightOut = morningPunches.some(mp => {
          const m = getBaghdadMinutes(mp.time).totalMinutes;
          return m >= windows.nightCheckoutStartMinutes && m <= windows.nightCheckoutEndMinutes;
        });
        if (!hasValidNightOut) {
          const lastMp = morningPunches[morningPunches.length - 1];
          const lastM = getBaghdadMinutes(lastMp.time);
          const hhmm = `${String(lastM.hours).padStart(2, '0')}:${String(lastM.minutes).padStart(2, '0')}`;
          morningHandoverEarlyNote = `خروج مبكر من خفر الأمس (${hhmm} بدل ${windows.nightEnd})`;
        }
      }

      // تسكين تصاعدي صارم: أول بصمة في check_in، الأخيرة في check_out (إن وُجدت أكثر من بصمة)، والوسطى في heartbeats
      const firstAll = filteredPunches[0];
      slots.check_in = firstAll.time;
      slots.check_in_location = firstAll.location;
      slots.check_in_device_id = firstAll.device_id;
      slots.check_in_snapshot_url = firstAll.snapshot_url;
      slots.check_in_verified_by_biometric = firstAll.verified_by_biometric;

      if (filteredPunches.length >= 2) {
        const lastAll = filteredPunches[filteredPunches.length - 1];
        slots.check_out = lastAll.time;
        slots.check_out_location = lastAll.location;
        slots.check_out_device_id = lastAll.device_id;
        slots.check_out_snapshot_url = lastAll.snapshot_url;
        slots.check_out_verified_by_biometric = lastAll.verified_by_biometric;
        for (let i = 1; i < filteredPunches.length - 1; i++) {
          heartbeats.push(filteredPunches[i]);
        }
      }
    } else if (shiftType === 'connected_night_night') {
      // يوم ثنائي المرحلة: إغلاق خفر الأمس صباحاً (قبل 11:00) + خفر اليوم الجديد (من 11:00 فما فوق)
      const morningPunches = filteredPunches.filter(p => getBaghdadMinutes(p.time).totalMinutes < 11 * 60);
      const nightPunches = filteredPunches.filter(p => getBaghdadMinutes(p.time).totalMinutes >= 11 * 60);

      for (const mp of morningPunches) {
        const { hours, minutes } = getBaghdadMinutes(mp.time);
        if (hours === 0 && minutes <= 30) midnightVerified = true;
      }
      for (const np of nightPunches) {
        const { hours, minutes } = getBaghdadMinutes(np.time);
        if (hours === 23 && minutes >= 30) midnightVerified = true;
      }

      if (morningPunches.length > 0) {
        const handoverCandidates = morningPunches.filter(mp => getBaghdadMinutes(mp.time).totalMinutes > 30);
        if (handoverCandidates.length > 0) {
          const lastHc = handoverCandidates[handoverCandidates.length - 1];
          const lastM = getBaghdadMinutes(lastHc.time);
          if (lastM.totalMinutes < windows.nightEndMinutes) {
            const hhmm = `${String(lastM.hours).padStart(2, '0')}:${String(lastM.minutes).padStart(2, '0')}`;
            morningHandoverEarlyNote = `خروج مبكر من خفر الأمس (${hhmm} بدل ${windows.nightEnd})`;
          }
        }
      }

      if (nightPunches.length === 0) {
        // لم يبدأ خفر اليوم بعد: بصمة الصباح هي خروج خفر الأمس (توضع في check_out ولا توضع في check_in كدخول للخفر!)
        const handoverOnly = morningPunches.filter(mp => getBaghdadMinutes(mp.time).totalMinutes > 30);
        if (handoverOnly.length > 0) {
          const outP = handoverOnly[handoverOnly.length - 1];
          slots.check_out = outP.time;
          slots.check_out_location = outP.location;
          slots.check_out_device_id = outP.device_id;
          slots.check_out_snapshot_url = outP.snapshot_url;
          slots.check_out_verified_by_biometric = outP.verified_by_biometric;
          for (const mp of morningPunches) {
            if (mp !== outP) heartbeats.push(mp);
          }
        } else {
          // بصمة منتصف ليل 00:00..00:30 فقط
          for (const mp of morningPunches) heartbeats.push(mp);
        }
      } else {
        // بدأ خفر اليوم: تسكين تصاعدي مع حفظ أول بصمة في check_in وآخر بصمة في check_out (إن تعددت)
        const firstAll = filteredPunches[0];
        slots.check_in = firstAll.time;
        slots.check_in_location = firstAll.location;
        slots.check_in_device_id = firstAll.device_id;
        slots.check_in_snapshot_url = firstAll.snapshot_url;
        slots.check_in_verified_by_biometric = firstAll.verified_by_biometric;

        if (filteredPunches.length >= 2) {
          const lastAll = filteredPunches[filteredPunches.length - 1];
          slots.check_out = lastAll.time;
          slots.check_out_location = lastAll.location;
          slots.check_out_device_id = lastAll.device_id;
          slots.check_out_snapshot_url = lastAll.snapshot_url;
          slots.check_out_verified_by_biometric = lastAll.verified_by_biometric;
          for (let i = 1; i < filteredPunches.length - 1; i++) {
            heartbeats.push(filteredPunches[i]);
          }
        }
      }
    } else if (isSecondDayContinuation) {
      // في اليوم الثاني (بعد انقلاب 00:00):
      for (const punch of filteredPunches) {
        const { hours, minutes, totalMinutes } = getBaghdadMinutes(punch.time);
        if (hours === 0 && minutes <= 30) {
          midnightVerified = true;
        }
        const isFinalOut =
          (totalMinutes >= checkOutWindowStartMins && totalMinutes <= checkOutWindowEndMins) ||
          punch.target_slot === 'check_out';

        if (isFinalOut) {
          slots.check_out = punch.time;
          slots.check_out_location = punch.location;
          slots.check_out_device_id = punch.device_id;
          slots.check_out_snapshot_url = punch.snapshot_url;
          slots.check_out_verified_by_biometric = punch.verified_by_biometric;
        } else {
          heartbeats.push(punch);
        }
      }

      // في تعويضية بعد الخفر: إذا لم يبصم عند 08:00 ومضى وقت الخروج (isEndOfDay)، تتحول آخر بصمة إثبات صباحية إلى خروج مبكر
      if (shiftType === 'connected_night_rest' && !slots.check_out && isEndOfDay && heartbeats.length > 0) {
        const lastHb = heartbeats.pop()!;
        slots.check_out = lastHb.time;
        slots.check_out_location = lastHb.location;
        slots.check_out_device_id = lastHb.device_id;
        slots.check_out_snapshot_url = lastHb.snapshot_url;
        slots.check_out_verified_by_biometric = lastHb.verified_by_biometric;
        const m = getBaghdadMinutes(lastHb.time);
        const hhmm = `${String(m.hours).padStart(2, '0')}:${String(m.minutes).padStart(2, '0')}`;
        morningHandoverEarlyNote = `خروج مبكر من الخفر (${hhmm} بدل ${windows.nightEnd})`;
      }
    } else {
      // الخانة 1: الدخول الرئيسي (أول بصمة مقبولة في اليوم)
      const firstPunch = filteredPunches[0];
      slots.check_in = firstPunch.time;
      slots.check_in_location = firstPunch.location;
      slots.check_in_device_id = firstPunch.device_id;
      slots.check_in_snapshot_url = firstPunch.snapshot_url;
      slots.check_in_verified_by_biometric = firstPunch.verified_by_biometric;

      const { hours: h0, minutes: m0 } = getBaghdadMinutes(firstPunch.time);
      if (h0 === 23 && m0 >= 30) midnightVerified = true;

      // فحص البصمات التالية
      for (let i = 1; i < filteredPunches.length; i++) {
        const punch = filteredPunches[i];
        const { hours, minutes, totalMinutes } = getBaghdadMinutes(punch.time);

        if (hours === 23 && minutes >= 30) {
          midnightVerified = true;
        }

        const isNormalOut =
          (shiftType === 'morning' || shiftType === 'evening' || shiftType === 'connected_morning_evening' || shiftType === 'connected_night_morning') &&
          totalMinutes >= checkOutWindowStartMins &&
          totalMinutes <= checkOutWindowEndMins;

        const isExplicitCheckout = punch.target_slot === 'check_out';

        if (isNormalOut || isExplicitCheckout) {
          slots.check_out = punch.time;
          slots.check_out_location = punch.location;
          slots.check_out_device_id = punch.device_id;
          slots.check_out_snapshot_url = punch.snapshot_url;
          slots.check_out_verified_by_biometric = punch.verified_by_biometric;
        } else {
          heartbeats.push(punch);
        }
      }

      // قاعدة البصمات الست والسابعة: إذا لم يُملأ check_out وكان لدينا أكثر من 4 نبضات إثبات (أي 6+ بصمات)،
      // نضع آخر بصمة في الخانة 6 (تستبدل السابعة السادسة) مع بقاء 1..4 في الخانات الوسطى
      if (!slots.check_out && heartbeats.length > 4) {
        const lastMovement = heartbeats[heartbeats.length - 1];
        slots.check_out = lastMovement.time;
        slots.check_out_location = lastMovement.location;
        slots.check_out_device_id = lastMovement.device_id;
        slots.check_out_snapshot_url = lastMovement.snapshot_url;
        slots.check_out_verified_by_biometric = lastMovement.verified_by_biometric;
      }
    }
  }

  // توزيع بصمات إثبات الحضور البينية على الخانات 2..5 (تُعرض كـ إثبات 1..4)
  if (heartbeats.length > 0 && !slots.time_leave_out) {
    slots.time_leave_out = heartbeats[0].time;
  }
  if (heartbeats.length > 1 && !slots.time_leave_return) {
    slots.time_leave_return = heartbeats[1].time;
  }
  if (heartbeats.length > 2 && !slots.time_leave_out_2) {
    slots.time_leave_out_2 = heartbeats[2].time;
  }
  if (heartbeats.length > 3 && !slots.time_leave_return_2) {
    slots.time_leave_return_2 = heartbeats[3].time;
  }

  // التحقق من تجاوز الـ 6 بصمات
  if (filteredPunches.length > 6) {
    hasOverflow = true;
  }

  // 7. حالة بصمة منتصف الليل (23:30-23:59 في اليوم الأول أو 00:00-00:30 في اليوم الثاني — تكفي بصمة واحدة)
  let midnightStatus: RosterEvaluationResult['midnightStatus'] = 'not_applicable';
  let supervisorAlert: string | undefined;

  const requiresMidnightBridge =
    shiftType === 'night' ||
    shiftType === 'connected_evening_night' ||
    shiftType === 'connected_night_night' ||
    requiresMidnightBridgeShift;

  if (requiresMidnightBridge) {
    if (midnightVerified) {
      midnightStatus = 'verified';
    } else if (isEndOfDay && isSecondDayContinuation) {
      midnightStatus = 'missing_virtual_red';
      supervisorAlert = 'لم يثبت الموظف حضوره في الخفارة عند الساعة 00:00 (23:30–00:30)';
    } else {
      midnightStatus = 'pending';
    }
  }

  // 8. تحديد الحالة العامة (Status) والملاحظات المختصرة الموحدة
  let status: RosterEvaluationResult['status'] = 'present';
  let notes = '';

  if (shiftType === 'connected_night_rest' || shiftType === 'connected_night_morning') {
    status = shiftType === 'connected_night_rest' ? 'rest_day' : morningHandoverEarlyNote ? 'early_leave' : 'present';
    notes = shiftType === 'connected_night_morning'
      ? 'استكمال خفارة متصل بصباحي (حتى 14:30)'
      : `استراحة مجدولة مع استكمال خفارة الأمس حتى ${windows.nightEnd}`;
    if (morningHandoverEarlyNote) notes = `${morningHandoverEarlyNote} | ${notes}`;
  } else if (shiftType === 'connected_night_night') {
    const nightStartPunch = filteredPunches.find(p => getBaghdadMinutes(p.time).totalMinutes >= 11 * 60);
    if (!nightStartPunch) {
      if (isEndOfDay) {
        status = 'absent';
        notes = morningHandoverEarlyNote
          ? `${morningHandoverEarlyNote} | غياب — لم تُسجل بصمة حضور لشفت الخفر`
          : (slots.check_out
              ? 'أنهى خفر الأمس | غياب — لم تُسجل بصمة حضور لشفت الخفر'
              : 'غياب — لم تُسجل بصمة حضور للشفت');
      } else {
        status = morningHandoverEarlyNote ? 'early_leave' : 'present';
        notes = slots.check_out
          ? `أنهى خفر الأمس (بانتظار بدء الخفر ${windows.nightStart})`
          : `استكمال خفارة (حتى ${windows.nightEnd})`;
        if (morningHandoverEarlyNote) notes = `${morningHandoverEarlyNote} | ${notes}`;
      }
    } else {
      const { totalMinutes } = getBaghdadMinutes(nightStartPunch.time);
      if (totalMinutes > windows.nightStartMinutes && !startTo) {
        status = 'late';
        const lateMins = totalMinutes - windows.nightStartMinutes;
        notes = `تأخر في الحضور (${lateMins} دقيقة)`;
      } else {
        status = 'present';
        notes = 'حضور مثبت للشفت';
      }
      if (morningHandoverEarlyNote) {
        notes = `${morningHandoverEarlyNote} | ${notes}`;
      }
      if (startTo) {
        notes += ` | زمنية بداية الشفت (${startTo.time_duration_minutes || 0}د)`;
      }
      if (endTo) {
        notes += ` | زمنية نهاية الشفت (${endTo.time_duration_minutes || 0}د)`;
      }
    }
  } else if (!slots.check_in) {
    status = 'absent';
    notes = morningHandoverEarlyNote
      ? `${morningHandoverEarlyNote} | لم تُسجل بصمة حضور الشفت المسائي`
      : 'غياب — لم تُسجل بصمة حضور للشفت';
  } else {
    // فحص التأخير بدون سماحية (0 دقيقة)
    // في حالة خفر الأمس + مسائي اليوم، نقيس تأخير الشفت المسائي من أول بصمة مسائية (>= 11:00) وليس من بصمة 00:00
    const shiftStartPunch =
      shiftType === 'connected_night_evening'
        ? filteredPunches.find(p => getBaghdadMinutes(p.time).totalMinutes >= 11 * 60)
        : { time: slots.check_in };

    const { totalMinutes } = shiftStartPunch
      ? getBaghdadMinutes(shiftStartPunch.time)
      : { totalMinutes: 0 };
    let shiftExpectedStartMins = 0;
    if (shiftType === 'morning' || shiftType === 'connected_morning_evening') {
      shiftExpectedStartMins = windows.rosterMorningStartMinutes; // 08:30 (صباحي مناوب بدون سماحية)
    } else if (shiftType === 'evening' || shiftType === 'connected_evening_night' || shiftType === 'connected_night_evening') {
      shiftExpectedStartMins = windows.eveningStartMinutes; // 14:00
    } else if (shiftType === 'night') {
      shiftExpectedStartMins = windows.nightStartMinutes; // 20:00
    }

    const graceMinutes = 0; // المناوب ليس لديه سماحية 30 دقيقة
    const allowedLimit = shiftExpectedStartMins + graceMinutes;

    if (shiftStartPunch && totalMinutes > allowedLimit && !startTo) {
      status = 'late';
      const lateMins = totalMinutes - shiftExpectedStartMins;
      notes = `تأخر في الحضور (${lateMins} دقيقة)`;
    } else {
      status = 'present';
      notes = 'حضور مثبت للشفت';
    }
    if (morningHandoverEarlyNote) {
      notes = `${morningHandoverEarlyNote} | ${notes}`;
    }

    if (startTo) {
      notes += ` | زمنية بداية الشفت (${startTo.time_duration_minutes || 0}د)`;
    }
    if (endTo) {
      notes += ` | زمنية نهاية الشفت (${endTo.time_duration_minutes || 0}د)`;
    }
  }

  let pdfNote: string | undefined;
  if (hasOverflow) {
    pdfNote = 'توجد بصمات إثبات إضافية مؤرشفة (أكثر من 6)';
    notes += ' | توجد بصمات إضافية (>6)';
  }

  return {
    slots,
    rawPunches: filteredPunches,
    shiftType,
    status,
    notes,
    pdfNote,
    hasOverflowPunches: hasOverflow,
    midnightStatus,
    supervisorAlert
  };
}
