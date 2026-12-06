/**
 * timesheetPunchProjector.ts
 * محرك إسقاط البصمات وتدقيق نوافذ الشفتات الحتمي للتقارير المتقدمة وPDF (النواة المعمارية: FE-ATT-01 — D172)
 *
 * الضوابط الحاكمة:
 * 1. الحد القاطع لليوم التقويمي هو الساعة 00:00 بتوقيت بغداد (00:00..23:59):
 *    أي بصمة عند 00:00 فما فوق تُرحَّل حتمياً لليوم التالي كأول بصمة.
 * 2. إسقاط البصمات الحقيقية لليوم تصاعدياً على الخانات الست لتطابق الصور 1:1 مع التوقيتات.
 * 3. قاعدة نافذة الشفتات للمناوبين: قبل موعد بدء الشفت بساعتين (حضور مبكر/نظامي) وبعده بساعتين (تأخير)،
 *    وما عداها يُعرض في الجدول دون تأثير مع ملاحظة «حضور شفت ... بلا تكليف».
 *    الاستثناء الوحيد: شفت الخفر غير المسبوق بمسائي (20:00) — أي بصمة بعد 22:00 حتى 00:30 = «نقص بصمة حضور للخفر».
 * 4. إغلاق شفت خفر الأمس صباحاً (08:00):
 *    - قبل 08:00 ولو بدقيقة = خروج مبكر من شفت الخفر.
 *    - من 08:00 إلى 10:00 = إغلاق نظامي سليم (وفي يوم الاستراحة تبقى الملاحظات فارغة --).
 *    - عند عدم وجود بصمة صباحية وكان حضوره لخفر الأمس ثابتاً = بصمة افتراضية 08:00 لإغلاق شفت الخفر.
 * 5. أيام الاستراحة المتكاملة (استراحة + غير مسبوق بخفر) والعطل والإجازات والتعويضيات المعتمدة:
 *    تُعرض البصمة توثيقياً فقط دون بصمة افتراضية أو نقص ساعات أو تلوين أحمر.
 */

import { format, parseISO, isValid } from 'date-fns';
import type { CompensatoryDayRecord } from '../services/compensatoryService';

export interface ProjectedPunch {
  time: string;
  baghdadDate: string; // YYYY-MM-DD in Asia/Baghdad
  baghdadMinutes: number; // 0..1439 in Asia/Baghdad
  hhmm: string; // HH:mm in Asia/Baghdad
  snapshotUrl?: string;
  location?: string;
  deviceId?: string;
  verifiedByBiometric?: boolean;
  notes?: string;
}

export interface RosterAuditFlags {
  isCompleteRestDay: boolean;
  isDocumentaryOnly: boolean;
  isCompensatoryDay: boolean;
  compensatoryWorkDate?: string;
  compensatoryReason?: string;
  // نتائج مطابقة الشفتات للمناوبين (نوافذ ±2 ساعة)
  isRosterAudit: boolean;
  prevNightAttendanceProven: boolean;
  handoverValid: boolean;
  handoverEarlyMins: number;
  isVirtualHandoverOut: boolean;
  morningLateMins: number;
  morningAbsent: boolean;
  eveningLateMins: number;
  eveningAbsent: boolean;
  nightLateMins: number;
  nightMissingStartPunch: boolean;
  nightAbsent: boolean;
  unscheduledMorningPunch: boolean;
  unscheduledEveningPunch: boolean;
  allScheduledShiftsAbsent: boolean;
}

export interface DayPunchProjection {
  realPunches: ProjectedPunch[];
  snapshots: { url: string; time: string }[];
  checkInIso: string | null;
  proof1Iso: string | null;
  proof2Iso: string | null;
  proof3Iso: string | null;
  proof4Iso: string | null;
  checkOutIso: string | null;
  isVirtualCheckout: boolean;
  isMidnightVirtual: boolean;
  midnightVerified: boolean;
  midnightVerifiedOnNextDay: boolean;
  hasOverflowPunches: boolean;
  totalRealPunchCount: number;
  audit: RosterAuditFlags;
}

export function getBaghdadDateParts(isoTime: string): {
  dateStr: string;
  hours: number;
  minutes: number;
  totalMinutes: number;
  hhmm: string;
  epochMs: number;
} | null {
  try {
    const d = parseISO(isoTime);
    if (!isValid(d)) return null;
    const epochMs = d.getTime();
    const bd = new Date(epochMs + 3 * 3600 * 1000);
    const y = bd.getUTCFullYear();
    const m = String(bd.getUTCMonth() + 1).padStart(2, '0');
    const day = String(bd.getUTCDate()).padStart(2, '0');
    const hours = bd.getUTCHours();
    const minutes = bd.getUTCMinutes();
    const hhmm = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
    return {
      dateStr: `${y}-${m}-${day}`,
      hours,
      minutes,
      totalMinutes: hours * 60 + minutes,
      hhmm,
      epochMs,
    };
  } catch {
    return null;
  }
}

export function shiftDateStr(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function buildBaghdadIso(dateStr: string, hhmm: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const utcMs = Date.UTC(y, m - 1, d, hh || 0, mm || 0, 0, 0) - 3 * 3600 * 1000;
  return new Date(utcMs).toISOString();
}

export function bucketEmployeeRealPunchesByBaghdadDate(empRecords: any[]): Map<string, ProjectedPunch[]> {
  const rawByDate = new Map<string, ProjectedPunch[]>();

  const pushPunch = (
    isoTime: string | null | undefined,
    extra?: { snapshotUrl?: string; location?: string; deviceId?: string; verifiedByBiometric?: boolean; notes?: string }
  ) => {
    if (!isoTime) return;
    const parts = getBaghdadDateParts(isoTime);
    if (!parts) return;
    const list = rawByDate.get(parts.dateStr) || [];
    list.push({
      time: isoTime,
      baghdadDate: parts.dateStr,
      baghdadMinutes: parts.totalMinutes,
      hhmm: parts.hhmm,
      snapshotUrl: extra?.snapshotUrl || undefined,
      location: extra?.location || undefined,
      deviceId: extra?.deviceId || undefined,
      verifiedByBiometric: extra?.verifiedByBiometric,
      notes: extra?.notes || undefined,
    });
    rawByDate.set(parts.dateStr, list);
  };

  for (const rec of empRecords) {
    if (!rec || rec._isEmpty || rec._isPadding) continue;

    const rawPunches: any[] = Array.isArray(rec.raw_punches) ? rec.raw_punches : [];
    const realRawPunches = rawPunches.filter(
      (p) => p && typeof p.time === 'string' && !p.is_virtual && !String(p.notes || '').includes('افتراضي')
    );

    if (realRawPunches.length > 0) {
      for (let idx = 0; idx < realRawPunches.length; idx++) {
        const p = realRawPunches[idx];
        let snap = typeof p.snapshot_url === 'string' && p.snapshot_url ? p.snapshot_url : undefined;
        if (!snap && idx === 0 && rec.check_in_snapshot_url) {
          snap = rec.check_in_snapshot_url;
        }
        if (
          !snap &&
          idx === realRawPunches.length - 1 &&
          realRawPunches.length >= 2 &&
          !rec.check_out_is_virtual &&
          rec.check_out_snapshot_url
        ) {
          snap = rec.check_out_snapshot_url;
        }
        pushPunch(p.time, {
          snapshotUrl: snap,
          location: p.location,
          deviceId: p.device_id,
          verifiedByBiometric: p.verified_by_biometric,
          notes: p.notes,
        });
      }
    } else {
      if (rec.check_in) {
        pushPunch(rec.check_in, {
          snapshotUrl: rec.check_in_snapshot_url || undefined,
          location: rec.check_in_location,
          deviceId: rec.check_in_device_id,
          verifiedByBiometric: rec.check_in_verified_by_biometric,
        });
      }
      if (rec.time_leave_out) pushPunch(rec.time_leave_out);
      if (rec.time_leave_return) pushPunch(rec.time_leave_return);
      if (rec.time_leave_out_2) pushPunch(rec.time_leave_out_2);
      if (rec.time_leave_return_2) pushPunch(rec.time_leave_return_2);
      if (
        rec.check_out &&
        !rec.check_out_is_virtual &&
        !String(rec.notes || '').includes('خروج نهائي افتراضي') &&
        !String(rec.notes || '').includes('بصمة خروج افتراضية')
      ) {
        pushPunch(rec.check_out, {
          snapshotUrl: rec.check_out_snapshot_url || undefined,
          location: rec.check_out_location,
          deviceId: rec.check_out_device_id,
          verifiedByBiometric: rec.check_out_verified_by_biometric,
        });
      }
    }
  }

  const cleanByDate = new Map<string, ProjectedPunch[]>();
  for (const [dateKey, list] of rawByDate.entries()) {
    const sorted = [...list].sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());
    const deduped: ProjectedPunch[] = [];
    for (const p of sorted) {
      const prev = deduped[deduped.length - 1];
      if (prev && Math.abs(new Date(p.time).getTime() - new Date(prev.time).getTime()) <= 10_000) {
        if (!prev.snapshotUrl && p.snapshotUrl) prev.snapshotUrl = p.snapshotUrl;
        continue;
      }
      deduped.push(p);
    }
    cleanByDate.set(dateKey, deduped);
  }

  return cleanByDate;
}

/**
 * فحص هل ثبت حضور الموظف في شفت خفر اليوم السابق:
 * - خفر وحيد (20:00): بأي بصمة من 18:00 (20:00 - 2س) حتى 23:59 أو بصمة منتصف ليل 00:00..00:30 اليوم التالي.
 * - مسائي + خفر (14:00 ثم 20:00): بحضوره المسائي (12:00..16:00) أو أي بصمة من 18:00 حتى 23:59 أو 00:00..00:30.
 */
function checkPrevNightAttendanceProven(
  prevShiftInfo: any,
  prevDayPunches: ProjectedPunch[],
  todayPunches: ProjectedPunch[]
): boolean {
  if (!prevShiftInfo?.isRoster || !prevShiftInfo?.isNight) return false;
  const hasTodayMidnight = todayPunches.some((p) => p.baghdadMinutes <= 30);
  if (hasTodayMidnight) return true;

  // حضور شفت الخفر (18:00..23:59)
  const hasNightWindowPunch = prevDayPunches.some((p) => p.baghdadMinutes >= 18 * 60);
  if (hasNightWindowPunch) return true;

  // إن كان مسبوقاً بمسائي: حضور المسائي (12:00..16:00) يُثبت الاستمرار في الخفر
  if (prevShiftInfo.isEvening) {
    const hasEveningWindowPunch = prevDayPunches.some(
      (p) => p.baghdadMinutes >= 12 * 60 && p.baghdadMinutes <= 16 * 60
    );
    if (hasEveningWindowPunch) return true;
  }

  // إن كان مسبوقاً بصباحي متصل (24 ساعة أو صباحي+خفر)
  if (prevShiftInfo.isMorning) {
    const hasMorningWindowPunch = prevDayPunches.some(
      (p) => p.baghdadMinutes >= 6 * 60 && p.baghdadMinutes <= 10 * 60
    );
    if (hasMorningWindowPunch) return true;
  }

  return false;
}

function emptyAuditFlags(): RosterAuditFlags {
  return {
    isCompleteRestDay: false,
    isDocumentaryOnly: false,
    isCompensatoryDay: false,
    isRosterAudit: false,
    prevNightAttendanceProven: false,
    handoverValid: false,
    handoverEarlyMins: 0,
    isVirtualHandoverOut: false,
    morningLateMins: 0,
    morningAbsent: false,
    eveningLateMins: 0,
    eveningAbsent: false,
    nightLateMins: 0,
    nightMissingStartPunch: false,
    nightAbsent: false,
    unscheduledMorningPunch: false,
    unscheduledEveningPunch: false,
    allScheduledShiftsAbsent: false,
  };
}

export function projectDayPunches(params: {
  dateStrKey: string;
  currentDateObj: Date;
  dayType: string;
  shiftInfo: any;
  prevShiftInfo?: any;
  punchesByDate: Map<string, ProjectedPunch[]>;
  baseRecord?: any;
  compensatoryDay?: CompensatoryDayRecord;
  hasApprovedFullDayLeave?: boolean;
}): DayPunchProjection {
  const {
    dateStrKey,
    currentDateObj,
    dayType,
    shiftInfo,
    prevShiftInfo,
    punchesByDate,
    baseRecord,
    compensatoryDay,
    hasApprovedFullDayLeave = false,
  } = params;

  const realPunches = punchesByDate.get(dateStrKey) || [];
  const prevDateKey = shiftDateStr(dateStrKey, -1);
  const nextDateKey = shiftDateStr(dateStrKey, 1);
  const prevDayPunches = punchesByDate.get(prevDateKey) || [];
  const nextDayPunches = punchesByDate.get(nextDateKey) || [];

  const nowBaghdad = getBaghdadDateParts(new Date().toISOString());
  const todayBaghdadStr = nowBaghdad?.dateStr || format(new Date(), 'yyyy-MM-dd');
  const isPastDay = dateStrKey < todayBaghdadStr;
  const isRestOrHoliday = dayType === 'استراحة' || dayType.startsWith('عطلة') || dayType === 'تفرغ';
  const isRoster = Boolean(shiftInfo?.isRoster);
  const prevHadNight = Boolean(prevShiftInfo?.isRoster && prevShiftInfo?.isNight);
  const prevNightAttendanceProven = checkPrevNightAttendanceProven(prevShiftInfo, prevDayPunches, realPunches);

  const audit = emptyAuditFlags();
  audit.prevNightAttendanceProven = prevNightAttendanceProven;

  if (compensatoryDay) {
    audit.isCompensatoryDay = true;
    audit.compensatoryWorkDate = compensatoryDay.compensated_work_date;
    audit.compensatoryReason = compensatoryDay.reason;
  }

  // ── جمع الصور الحقيقية لهذا اليوم فقط ──
  const snapshots: { url: string; time: string }[] = [];
  const seenUrls = new Set<string>();
  for (const p of realPunches) {
    if (p.snapshotUrl && !seenUrls.has(p.snapshotUrl)) {
      seenUrls.add(p.snapshotUrl);
      snapshots.push({ url: p.snapshotUrl, time: p.hhmm });
    }
  }
  if (snapshots.length === 0 && baseRecord?.check_in_snapshot_url && realPunches.length > 0) {
    snapshots.push({ url: baseRecord.check_in_snapshot_url, time: realPunches[0].hhmm });
  }

  let checkInIso: string | null = null;
  let proof1Iso: string | null = null;
  let proof2Iso: string | null = null;
  let proof3Iso: string | null = null;
  let proof4Iso: string | null = null;
  let checkOutIso: string | null = null;
  let isVirtualCheckout = false;
  let isMidnightVirtual = false;
  let midnightVerified = false;
  let midnightVerifiedOnNextDay = false;

  const n = realPunches.length;
  const hasOverflowPunches = n > 6;

  // دالة مساعدة لتسكين البصمات الحقيقية تصاعدياً بدون حقن أي بصمة افتراضية
  const placeRealPunchesOnly = (punches: ProjectedPunch[]) => {
    if (punches.length === 0) return;
    checkInIso = punches[0].time;
    if (punches.length === 2) {
      checkOutIso = punches[1].time;
    } else if (punches.length >= 3) {
      checkOutIso = punches[punches.length - 1].time;
      const middles = punches.slice(1, punches.length - 1);
      proof1Iso = middles[0]?.time || null;
      proof2Iso = middles[1]?.time || null;
      proof3Iso = middles[2]?.time || null;
      proof4Iso = middles[3]?.time || null;
    }
  };

  // ─── 1. يوم تعويضية معتمدة (للصباحي والمناوب) أو عطلة/إجازة للصباحي ───
  if (compensatoryDay || (!isRoster && (isRestOrHoliday || hasApprovedFullDayLeave))) {
    audit.isDocumentaryOnly = true;
    placeRealPunchesOnly(realPunches);
    void currentDateObj;
    return {
      realPunches,
      snapshots,
      checkInIso,
      proof1Iso,
      proof2Iso,
      proof3Iso,
      proof4Iso,
      checkOutIso,
      isVirtualCheckout: false,
      isMidnightVirtual: false,
      midnightVerified: false,
      midnightVerifiedOnNextDay: false,
      hasOverflowPunches,
      totalRealPunchCount: n,
      audit,
    };
  }

  // ─── 2. يوم استراحة للمناوب ───
  if (isRoster && isRestOrHoliday) {
    // الشرط المزدوج للاستراحة المتكاملة: استراحة + لا يسبقه خفر في الأمس
    if (!prevHadNight) {
      audit.isCompleteRestDay = true;
      audit.isDocumentaryOnly = true;
      placeRealPunchesOnly(realPunches);
      void currentDateObj;
      return {
        realPunches,
        snapshots,
        checkInIso,
        proof1Iso,
        proof2Iso,
        proof3Iso,
        proof4Iso,
        checkOutIso,
        isVirtualCheckout: false,
        isMidnightVirtual: false,
        midnightVerified: false,
        midnightVerifiedOnNextDay: false,
        hasOverflowPunches,
        totalRealPunchCount: n,
        audit,
      };
    }

    // استراحة مسبوقة بخفر يوم أمس (مثل السبت 5/12 بعد خفر الجمعة!)
    audit.isRosterAudit = true;
    // بصمة إغلاق خفر الأمس صباحاً (بعد 00:30 وحتى 10:00)
    const morningHandoverPunches = realPunches.filter(
      (p) => p.baghdadMinutes > 30 && p.baghdadMinutes <= 10 * 60
    );
    const laterRestPunches = realPunches.filter((p) => p.baghdadMinutes > 10 * 60);

    if (morningHandoverPunches.length > 0) {
      const lastHandover = morningHandoverPunches[morningHandoverPunches.length - 1];
      if (lastHandover.baghdadMinutes < 8 * 60) {
        audit.handoverEarlyMins = 8 * 60 - lastHandover.baghdadMinutes;
      } else {
        // 08:00 حتى 10:00: إغلاق سليم 100% بدون أي ملاحظة خطأ!
        audit.handoverValid = true;
      }
      // إن كانت بصمة تسليم الخفر هي البصمة الوحيدة في يوم الاستراحة -> تُعرض مرة واحدة فقط في خانة «خروج»
      if (n === 1) {
        checkInIso = null;
        checkOutIso = lastHandover.time;
      } else {
        placeRealPunchesOnly(realPunches);
      }
      if (laterRestPunches.length > 0) {
        audit.isDocumentaryOnly = true;
      }
    } else if (n > 0) {
      // مثلاً بصمة منتصف ليل 00:01 بدون تسليم 08:00 أو بصمة مسائية في الاستراحة
      placeRealPunchesOnly(realPunches);
      if (prevNightAttendanceProven && isPastDay) {
        // لم يُغلق خفر الأمس صباحاً -> حقن 08:00 افتراضية لإغلاق الخفر
        checkOutIso = buildBaghdadIso(dateStrKey, '08:00');
        isVirtualCheckout = true;
        audit.isVirtualHandoverOut = true;
      } else if (laterRestPunches.length > 0) {
        audit.isDocumentaryOnly = true;
      }
    } else if (prevNightAttendanceProven && isPastDay) {
      // لم يبصم أي شيء في يوم الاستراحة رغم ثبوت حضوره خفر الأمس -> حقن 08:00 افتراضية لإغلاق الخفر
      checkOutIso = buildBaghdadIso(dateStrKey, '08:00');
      isVirtualCheckout = true;
      audit.isVirtualHandoverOut = true;
    }

    void currentDateObj;
    return {
      realPunches,
      snapshots,
      checkInIso,
      proof1Iso,
      proof2Iso,
      proof3Iso,
      proof4Iso,
      checkOutIso,
      isVirtualCheckout,
      isMidnightVirtual: false,
      midnightVerified: false,
      midnightVerifiedOnNextDay: false,
      hasOverflowPunches,
      totalRealPunchCount: n,
      audit,
    };
  }

  // ─── 3. يوم عمل لموظف مناوب (محرك نوافذ الشفتات ±2 ساعة — D172) ───
  if (isRoster) {
    audit.isRosterAudit = true;

    if (n === 0) {
      // لا بصمات في هذا اليوم؛ نفحص فقط إن كان مطالباً بإغلاق خفر أمس الثابت حضوره
      if (prevNightAttendanceProven && isPastDay && !shiftInfo.isMorning) {
        checkOutIso = buildBaghdadIso(dateStrKey, '08:00');
        isVirtualCheckout = true;
        audit.isVirtualHandoverOut = true;
      }
      void currentDateObj;
      return {
        realPunches,
        snapshots,
        checkInIso,
        proof1Iso,
        proof2Iso,
        proof3Iso,
        proof4Iso,
        checkOutIso,
        isVirtualCheckout,
        isMidnightVirtual: false,
        midnightVerified: false,
        midnightVerifiedOnNextDay: false,
        hasOverflowPunches: false,
        totalRealPunchCount: 0,
        audit,
      };
    }

    const hasMorningShift = Boolean(shiftInfo.isMorning);
    const hasEveningShift = Boolean(shiftInfo.isEvening);
    const hasNightShift = Boolean(shiftInfo.isNight);

    // أ) فحص إغلاق خفر الأمس صباحاً (08:00) إذا كان اليوم غير صباحي ومسبوقاً بخفر
    if (prevHadNight && !hasMorningShift) {
      const handoverPunches = realPunches.filter((p) => p.baghdadMinutes > 30 && p.baghdadMinutes <= 10 * 60);
      if (handoverPunches.length > 0) {
        const lastH = handoverPunches[handoverPunches.length - 1];
        if (lastH.baghdadMinutes < 8 * 60) {
          audit.handoverEarlyMins = 8 * 60 - lastH.baghdadMinutes;
        } else {
          audit.handoverValid = true;
        }
      } else if (prevNightAttendanceProven && isPastDay) {
        audit.isVirtualHandoverOut = true;
      }
    }

    // ب) فحص الشفت الصباحي للمناوب (08:00 ± 2 ساعة = 06:00..10:00)
    let morningAttended = false;
    if (hasMorningShift) {
      const mPunch = realPunches.find((p) => p.baghdadMinutes >= 6 * 60 && p.baghdadMinutes <= 10 * 60);
      if (mPunch) {
        morningAttended = true;
        if (mPunch.baghdadMinutes > 8 * 60) {
          audit.morningLateMins = mPunch.baghdadMinutes - 8 * 60;
        }
      } else if (prevNightAttendanceProven) {
        // استمرار من خفر الأمس مباشرة للصباحي
        morningAttended = true;
      } else if (isPastDay || (nowBaghdad && nowBaghdad.totalMinutes > 10 * 60)) {
        audit.morningAbsent = true;
      }
    } else if (!prevHadNight) {
      // ليس لديه شفت صباحي ولا يسبقه خفر -> أي بصمة صباحية (06:00..11:59) تُسجل بلا تكليف وتُهمل كتأثير
      const strayMorning = realPunches.some((p) => p.baghdadMinutes >= 6 * 60 && p.baghdadMinutes < 12 * 60);
      if (strayMorning) audit.unscheduledMorningPunch = true;
    }

    // ج) فحص الشفت المسائي للمناوب (14:00 ± 2 ساعة = 12:00..16:00)
    let eveningAttended = false;
    if (hasEveningShift) {
      const ePunch = realPunches.find((p) => p.baghdadMinutes >= 12 * 60 && p.baghdadMinutes <= 16 * 60);
      if (ePunch) {
        eveningAttended = true;
        if (ePunch.baghdadMinutes > 14 * 60) {
          audit.eveningLateMins = ePunch.baghdadMinutes - 14 * 60;
        }
      } else if (hasMorningShift && morningAttended) {
        // شفت صباحي متصل بمسائي
        eveningAttended = true;
      } else if (isPastDay || (nowBaghdad && nowBaghdad.totalMinutes > 16 * 60)) {
        audit.eveningAbsent = true;
      }
    } else {
      // ليس لديه شفت مسائي -> أي بصمة في نطاق المسائي (12:00..17:59) تُسجل «حضور شفت مسائي بلا تكليف» وتُهمل كتأثير!
      // (نستثني خروج الشفت الصباحي 14:00..16:00 إذا كان لديه شفت صباحي!)
      if (!hasMorningShift) {
        const strayEvening = realPunches.some((p) => p.baghdadMinutes >= 12 * 60 && p.baghdadMinutes < 18 * 60);
        if (strayEvening) audit.unscheduledEveningPunch = true;
      }
    }

    // د) فحص شفت الخفر (20:00 ± 2 ساعة = 18:00..22:00 + استثناء 22:01..00:30 = نقص بصمة حضور للخفر)
    let nightAttended = false;
    if (hasNightShift) {
      const hasDay1Midnight = realPunches.some((p) => p.baghdadMinutes >= 23 * 60 + 30);
      const hasDay2Midnight = nextDayPunches.some((p) => p.baghdadMinutes <= 30);
      midnightVerified = hasDay1Midnight || hasDay2Midnight;
      midnightVerifiedOnNextDay = !hasDay1Midnight && hasDay2Midnight;

      if (hasEveningShift && eveningAttended) {
        // خفر متصل بمسائي حضره الموظف -> يُعد حاضراً بالاستمرار ولا يحتاج بصمة بداية منفصلة عند 20:00
        nightAttended = true;
      } else {
        // خفر وحيد (أو غاب عن المسائي قبله)
        const nStartPunch = realPunches.find((p) => p.baghdadMinutes >= 18 * 60 && p.baghdadMinutes <= 22 * 60);
        if (nStartPunch) {
          nightAttended = true;
          if (nStartPunch.baghdadMinutes > 20 * 60) {
            audit.nightLateMins = nStartPunch.baghdadMinutes - 20 * 60;
          }
        } else {
          // الاستثناء المعتمد: أي بصمة بعد 22:00 حتى منتصف الليل (أو 00:00..00:30 التالي) = حاضر لكن نقص بصمة حضور للخفر
          const lateNightPresence =
            realPunches.some((p) => p.baghdadMinutes > 22 * 60) || hasDay2Midnight;
          if (lateNightPresence) {
            nightAttended = true;
            audit.nightMissingStartPunch = true;
          } else if (isPastDay || (nowBaghdad && nowBaghdad.totalMinutes > 22 * 60)) {
            audit.nightAbsent = true;
          }
        }
      }
    }

    // هل غاب عن كل الشفتات المكلّف بها اليوم (ولم يحضر أي شفت مجدول)؟
    const scheduledCount = (hasMorningShift ? 1 : 0) + (hasEveningShift ? 1 : 0) + (hasNightShift ? 1 : 0);
    const absentCount = (audit.morningAbsent ? 1 : 0) + (audit.eveningAbsent ? 1 : 0) + (audit.nightAbsent ? 1 : 0);
    audit.allScheduledShiftsAbsent = scheduledCount > 0 && absentCount === scheduledCount;

    // هـ) تسكين الخانات الست بترتيب تصاعدي صارم + قرار البصمة الافتراضية (فقط لمن ثبت حضوره في الشفت!)
    if (audit.allScheduledShiftsAbsent) {
      // غائب عن كافة الشفتات المكلّف بها: نعرض البصمات الشاردة (مثل 08:02 أو 14:20) للشفافية فقط، بلا 23:59 وبلا خروج افتراضي!
      placeRealPunchesOnly(realPunches);
      if (audit.isVirtualHandoverOut && !checkOutIso) {
        checkOutIso = buildBaghdadIso(dateStrKey, '08:00');
        isVirtualCheckout = true;
      }
    } else if (hasNightShift && nightAttended) {
      const hasDay1Midnight = realPunches.some((p) => p.baghdadMinutes >= 23 * 60 + 30);
      const midnightDeadlinePassed =
        dateStrKey < shiftDateStr(todayBaghdadStr, -1) ||
        (dateStrKey === shiftDateStr(todayBaghdadStr, -1) && (nowBaghdad ? nowBaghdad.totalMinutes > 35 : true));

      checkInIso = realPunches[0].time;
      if (hasDay1Midnight) {
        if (n >= 2) {
          checkOutIso = realPunches[n - 1].time;
          const middles = realPunches.slice(1, n - 1);
          proof1Iso = middles[0]?.time || null;
          proof2Iso = middles[1]?.time || null;
          proof3Iso = middles[2]?.time || null;
          proof4Iso = middles[3]?.time || null;
        }
      } else if (midnightVerifiedOnNextDay) {
        const middles = realPunches.slice(1);
        proof1Iso = middles[0]?.time || null;
        proof2Iso = middles[1]?.time || null;
        proof3Iso = middles[2]?.time || null;
        proof4Iso = middles[3]?.time || null;
        checkOutIso = null;
      } else {
        const middles = realPunches.slice(1);
        proof1Iso = middles[0]?.time || null;
        proof2Iso = middles[1]?.time || null;
        proof3Iso = middles[2]?.time || null;
        proof4Iso = middles[3]?.time || null;
        if (midnightDeadlinePassed) {
          checkOutIso = buildBaghdadIso(dateStrKey, '23:59');
          isVirtualCheckout = true;
          isMidnightVirtual = true;
        }
      }
    } else {
      // شفت صباحي أو مسائي أو صباحي+مسائي للمناوب (بدون خفر)
      placeRealPunchesOnly(realPunches);
      if (n === 1 && isPastDay) {
        const fallbackOut = shiftInfo?.expectedOut || (hasEveningShift ? '20:00' : '15:00');
        checkOutIso = buildBaghdadIso(dateStrKey, fallbackOut);
        isVirtualCheckout = true;
      }
    }

    void currentDateObj;
    return {
      realPunches,
      snapshots,
      checkInIso,
      proof1Iso,
      proof2Iso,
      proof3Iso,
      proof4Iso,
      checkOutIso,
      isVirtualCheckout,
      isMidnightVirtual,
      midnightVerified,
      midnightVerifiedOnNextDay,
      hasOverflowPunches,
      totalRealPunchCount: n,
      audit,
    };
  }

  // ─── 4. يوم عمل اعتيادي للموظف الصباحي (أو الدوام الخاص) ───
  if (n === 0) {
    void currentDateObj;
    return {
      realPunches,
      snapshots,
      checkInIso,
      proof1Iso,
      proof2Iso,
      proof3Iso,
      proof4Iso,
      checkOutIso,
      isVirtualCheckout: false,
      isMidnightVirtual: false,
      midnightVerified: false,
      midnightVerifiedOnNextDay: false,
      hasOverflowPunches: false,
      totalRealPunchCount: 0,
      audit,
    };
  }

  placeRealPunchesOnly(realPunches);
  if (n === 1 && isPastDay) {
    const fallbackOut = shiftInfo?.expectedOut || '15:00';
    checkOutIso = buildBaghdadIso(dateStrKey, fallbackOut);
    isVirtualCheckout = true;
  }

  void currentDateObj;
  return {
    realPunches,
    snapshots,
    checkInIso,
    proof1Iso,
    proof2Iso,
    proof3Iso,
    proof4Iso,
    checkOutIso,
    isVirtualCheckout,
    isMidnightVirtual,
    midnightVerified,
    midnightVerifiedOnNextDay,
    hasOverflowPunches,
    totalRealPunchCount: n,
    audit,
  };
}

export function buildProjectedRecord(baseRecord: any, projection: DayPunchProjection, dateStrKey: string): any {
  const isEmpty =
    projection.totalRealPunchCount === 0 &&
    !projection.audit.isVirtualHandoverOut &&
    !projection.audit.isCompensatoryDay;

  return {
    ...(baseRecord || {}),
    _isEmpty: isEmpty,
    _projectedDateKey: dateStrKey,
    _projection: projection,
    _audit: projection.audit,
    check_in: projection.checkInIso,
    time_leave_out: projection.proof1Iso,
    time_leave_return: projection.proof2Iso,
    time_leave_out_2: projection.proof3Iso,
    time_leave_return_2: projection.proof4Iso,
    check_out: projection.checkOutIso,
    check_out_is_virtual: projection.isVirtualCheckout,
    _isMidnightVirtual: projection.isMidnightVirtual,
    _midnightVerifiedOnNextDay: projection.midnightVerifiedOnNextDay,
    check_in_snapshot_url:
      projection.snapshots[0]?.url || (projection.totalRealPunchCount > 0 ? baseRecord?.check_in_snapshot_url : null) || null,
    check_out_snapshot_url:
      projection.isVirtualCheckout
        ? null
        : (projection.snapshots.length > 1 ? projection.snapshots[projection.snapshots.length - 1].url : null),
    raw_punches: projection.realPunches.map((p) => ({
      time: p.time,
      snapshot_url: p.snapshotUrl,
      location: p.location,
      device_id: p.deviceId,
      verified_by_biometric: p.verifiedByBiometric,
      notes: p.notes,
    })),
  };
}
