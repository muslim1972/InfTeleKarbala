import type { AttendanceRecord } from '../types';
import type { ShiftType } from './shiftRules';
import { countRealPunches } from './shiftRules';
import { resolveEffectiveDutyWindows, type ResolvedDutyWindows } from './shiftScheduleUtils';

export interface RawPunch {
  kiosk_match?: { version: string; distance: number; gap: number | null; frames: number };
  time: string;
  location?: string;
  device_id?: string;
  snapshot_url?: string;
  notes?: string;
  verified_by_biometric?: boolean;
  is_virtual?: boolean; // البصمات الافتراضية المحقونة تلقائياً بواسطة النظام
  target_slot?: 'check_in' | 'time_leave_out' | 'time_leave_return' | 'time_leave_out_2' | 'time_leave_return_2' | 'check_out' | 'update_check_out';
}

/**
 * تحويل وقت بالساعات والدقائق بتوقيت بغداد إلى ISO UTC string دقيق
 */
function toBaghdadIsoString(dateStr: string, hour: number, minute: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const utcMillis = Date.UTC(y, m - 1, d, hour, minute, 0, 0) - (3 * 3600 * 1000);
  return new Date(utcMillis).toISOString();
}

/**
 * خوارزمية تصنيف وفرز البصمات ومعالجة حالات الورديات وانتقال منتصف الليل
 */
export function categorizePunches(
  rawPunches: RawPunch[],
  yesterdayRecord?: AttendanceRecord | null,
  todayDateStr?: string, // YYYY-MM-DD
  shiftType: ShiftType = 'morning',
  isEndOfDayEvaluation: boolean = false,
  hasConnectedShifts: boolean = false,
  windows: ResolvedDutyWindows = resolveEffectiveDutyWindows()
): Partial<AttendanceRecord> {
  if (!rawPunches || rawPunches.length === 0) return {};

  // 1. Sort punches by time
  const sortedPunches = [...rawPunches].sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());

  // 2. تطبيق مهلة الأمان (3 دقائق للمعتاد، ودقيقة واحدة للمناوب بالشفتات المتصلة) لمنع التكرار العرضي
  // مع الحفاظ على كل بصمة جديدة بعد انقضاء المهلة
  const cooldownMs = (shiftType === 'shift' && hasConnectedShifts) ? 60 * 1000 : 3 * 60 * 1000;
  const filteredPunches: RawPunch[] = [];
  let i = 0;
  while (i < sortedPunches.length) {
    let j = i + 1;
    while (
      j < sortedPunches.length &&
      new Date(sortedPunches[j].time).getTime() - new Date(sortedPunches[j - 1].time).getTime() <= cooldownMs
    ) {
      j++;
    }
    // في مهلة الدخول نعتمد أول بصمة، وفي مهلة الخروج/الانصراف نعتمد آخر بصمة
    if (filteredPunches.length % 2 === 0) {
      filteredPunches.push(sortedPunches[i]);
    } else {
      filteredPunches.push(sortedPunches[j - 1]);
    }
    i = j;
  }

  let finalNotes = '';

  const updates: any = {
    raw_punches: filteredPunches,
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
    
    time_leave_out: null,
    time_leave_return: null,
    time_leave_out_2: null,
    time_leave_return_2: null,
  };

  // 3. فحص حالة دوام المناوب الممتد عبر منتصف الليل (Overnight Follow-up Check)
  // إذا كان الموظف مناوباً + له بصمة صباحية واحدة فقط اليوم (عدد فردي) + بصمات الأمس الحقيقية كانت فردية (1 أو 3 أو 5)
  const yesterdayRealCount = yesterdayRecord ? countRealPunches(yesterdayRecord.raw_punches) : 0;
  const yesterdayWasOdd = yesterdayRealCount % 2 === 1 || (yesterdayRecord?.check_in && !yesterdayRecord?.check_out);

  if (shiftType === 'shift' && filteredPunches.length === 1 && yesterdayWasOdd && todayDateStr) {
    const firstPunch = filteredPunches[0];
    const punchDate = new Date(firstPunch.time);
    // 12:00 PM Baghdad is 09:00 UTC
    const baghdadHour = (punchDate.getUTCHours() + 3) % 24;

    // إذا كانت البصمة في الفترة الصباحية حتى 12:00 ظهراً وتكمل خفر الأمس
    if (baghdadHour <= 12) {
      const virtualInTime = toBaghdadIsoString(todayDateStr, 0, 1); // 00:01 AM Baghdad
      
      updates.check_in = virtualInTime;
      updates.check_in_location = firstPunch.location;
      updates.check_in_device_id = firstPunch.device_id;
      
      updates.check_out = firstPunch.time;
      updates.check_out_location = firstPunch.location;
      updates.check_out_device_id = firstPunch.device_id;
      updates.check_out_snapshot_url = firstPunch.snapshot_url;
      updates.check_out_verified_by_biometric = firstPunch.verified_by_biometric;

      const virtualInNote = '(دخول اولي افتراضي)';
      updates.notes = finalNotes ? `${finalNotes} | ${virtualInNote}` : virtualInNote;
      return updates;
    }
  }

  // 4. التوزيع القياسي للبصمات من 1 إلى 6
  if (filteredPunches.length > 0) {
    updates.check_in = filteredPunches[0].time;
    updates.check_in_location = filteredPunches[0].location;
    updates.check_in_device_id = filteredPunches[0].device_id;
    updates.check_in_snapshot_url = filteredPunches[0].snapshot_url;
    updates.check_in_verified_by_biometric = filteredPunches[0].verified_by_biometric;
  }

  if (filteredPunches.length === 2) {
    const p2 = filteredPunches[1];
    const p2Date = new Date(p2.time);
    const p2BaghdadMinutes = ((p2Date.getUTCHours() + 3) % 24) * 60 + p2Date.getUTCMinutes();

    const isExplicitTimeLeaveOut = p2.target_slot === 'time_leave_out' || p2.notes?.includes('إجازة زمنية') || p2.notes?.includes('مغادرة مؤقتة');
    const isExplicitCheckOut = p2.target_slot === 'check_out';
    const isShiftEndWindow = shiftType === 'morning'
      ? p2BaghdadMinutes >= Math.max(0, windows.morningEarlyLeaveLimitMinutes - 30)
      : p2BaghdadMinutes >= Math.max(0, windows.eveningEndMinutes - 120);

    if (isExplicitCheckOut || isShiftEndWindow) {
      setOutData(updates, p2, 'check_out');
    } else if (isExplicitTimeLeaveOut) {
      setOutData(updates, p2, 'time_leave_out');
    } else {
      // بصمة تأكيدية إضافية أثناء التواجد في الدوام الصباحي دون طلب خروج
      // تبقى مسجلة وموثقة في raw_punches، دون قطع الدوام أو فتح مغادرة مؤقتة
    }
  } else if (filteredPunches.length > 2) {
    const lastPunch = filteredPunches[filteredPunches.length - 1];
    const lastDate = new Date(lastPunch.time);
    const lastBaghdadMinutes = ((lastDate.getUTCHours() + 3) % 24) * 60 + lastDate.getUTCMinutes();
    const isExplicitCheckOut = lastPunch.target_slot === 'check_out';
    const isShiftEndWindow = shiftType === 'morning' 
      ? lastBaghdadMinutes >= Math.max(0, windows.morningEarlyLeaveLimitMinutes - 30)
      : (shiftType === 'shift' && hasConnectedShifts 
          ? (lastBaghdadMinutes >= Math.max(0, windows.nightCheckoutStartMinutes - 30) && lastBaghdadMinutes <= windows.nightCheckoutEndMinutes + 30) 
          : lastBaghdadMinutes >= Math.max(0, windows.eveningEndMinutes - 60));

    if (isExplicitCheckOut || isShiftEndWindow) {
      setOutData(updates, lastPunch, 'check_out');
    }

    // فحص البصمات الوسطى: فقط البصمات الموسومة صراحة كإجازة زمنية أو استراحة تُعيّن كـ time_leave
    const middlePunches = filteredPunches.slice(1, -1);
    const timeLeavePunches = middlePunches.filter(p => 
      p.target_slot === 'time_leave_out' || 
      p.target_slot === 'time_leave_return' || 
      p.target_slot === 'time_leave_out_2' || 
      p.target_slot === 'time_leave_return_2' ||
      p.notes?.includes('إجازة زمنية') ||
      p.notes?.includes('استراحة')
    );

    if (timeLeavePunches.length > 0) {
      if (timeLeavePunches[0]) setOutData(updates, timeLeavePunches[0], 'time_leave_out');
      if (timeLeavePunches[1]) setOutData(updates, timeLeavePunches[1], 'time_leave_return');
      if (timeLeavePunches[2]) setOutData(updates, timeLeavePunches[2], 'time_leave_out_2');
      if (timeLeavePunches[3]) setOutData(updates, timeLeavePunches[3], 'time_leave_return_2');
    } else if (middlePunches.length > 4) {
      finalNotes = 'يرجى المراجعة , كثير البصمات';
    }
  }

  // 6. فحص وإدراج الخروج الافتراضي الإجباري عند نهاية اليوم إذا كانت البصمات فردية
  if (isEndOfDayEvaluation && filteredPunches.length % 2 === 1 && todayDateStr) {
    const mEndH = Math.floor(windows.morningEndMinutes / 60);
    const mEndM = windows.morningEndMinutes % 60;
    const virtualOutTime = shiftType === 'morning' 
      ? toBaghdadIsoString(todayDateStr, mEndH, mEndM)
      : toBaghdadIsoString(todayDateStr, 23, 58); // 23:58 Baghdad (قبل حاجز فحص 23:59)

    updates.check_out = virtualOutTime;
    const virtualOutNote = '(خروج نهائي افتراضي)';
    finalNotes = finalNotes ? `${finalNotes} | ${virtualOutNote}` : virtualOutNote;
  }

  if (finalNotes) {
    updates.notes = finalNotes;
  }

  return updates;
}

function setOutData(updates: any, punch: RawPunch, keyPrefix: string) {
  updates[keyPrefix] = punch.time;
  if (keyPrefix === 'check_out') {
    updates.check_out_location = punch.location;
    updates.check_out_device_id = punch.device_id;
    updates.check_out_snapshot_url = punch.snapshot_url;
    updates.check_out_verified_by_biometric = punch.verified_by_biometric;
  }
}
