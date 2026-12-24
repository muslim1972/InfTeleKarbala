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
 *    تُعرض البصمة توثيقياً فقط دون بصمة افتراضية أو عجز أو تلوين أحمر.
 */

import { format, parseISO, isValid } from 'date-fns';
import type { CompensatoryDayRecord } from '../services/compensatoryService';
import { isNightHandoverMinute, resolveEffectiveDutyWindows, type ResolvedDutyWindows } from './shiftScheduleUtils';
import {
  rosterArrivalLimit, rosterEarlyMinutes, rosterLateMinutes, type ReportTimeOff,
} from '../../timeOff/policy/rosterTimeOffPolicy';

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
  handoverPending?: boolean;
  handoverEarlyMins: number;
  isVirtualHandoverOut: boolean;
  handoverOutIso?: string | null;
  awaitingTodayShift?: boolean;
  todayShiftStartLabel?: string;
  morningLateMins: number;
  morningAbsent: boolean;
  eveningLateMins: number;
  eveningAbsent: boolean;
  nightLateMins: number;
  nightMissingStartPunch: boolean;
  nightAbsent: boolean;
  unscheduledMorningPunch: boolean;
  unscheduledEveningPunch: boolean;
  unscheduledNightPunch: boolean;
  allScheduledShiftsAbsent: boolean;
  // مخرجات موحدة (Single Source of Truth) لمنع الانفصام بين الحسابات والملاحظات
  shiftEarlyOutMins: number;
  effectiveWorkedMins: number | null;
}

export interface DayPunchProjection {
  realPunches: ProjectedPunch[];
  snapshots: { url: string; time: string; timestamp?: string }[];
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
export function checkPrevNightAttendanceProven(
  prevShiftInfo: any,
  prevDayPunches: ProjectedPunch[],
  todayPunches: ProjectedPunch[],
  dw: ResolvedDutyWindows
): boolean {
  if (!prevShiftInfo?.isRoster || !prevShiftInfo?.isNight) return false;
  const hasTodayMidnight = todayPunches.some((p) => p.baghdadMinutes <= 30);
  if (hasTodayMidnight) return true;

  const ngWinMin = Math.max(0, dw.nightStartMinutes - 120);
  const evWinMin = Math.max(0, dw.eveningStartMinutes - 120);
  const evWinMax = dw.eveningStartMinutes + 120;
  const rmWinMin = Math.max(0, dw.rosterMorningStartMinutes - 120);
  const rmWinMax = dw.rosterMorningStartMinutes + 120;

  // حضور شفت الخفر (nightStart - 2س .. 23:59)
  const hasNightWindowPunch = prevDayPunches.some((p) => p.baghdadMinutes >= ngWinMin);
  if (hasNightWindowPunch) return true;

  // إن كان مسبوقاً بمسائي: حضور المسائي (eveningStart ± 2س) يُثبت الاستمرار في الخفر
  if (prevShiftInfo.isEvening) {
    const hasEveningWindowPunch = prevDayPunches.some(
      (p) => p.baghdadMinutes >= evWinMin && p.baghdadMinutes <= evWinMax
    );
    if (hasEveningWindowPunch) return true;
  }

  // فقط شفت 24 ساعة متصلة (صباحي + مسائي + خفر): حضور الصباحي يُثبت الاستمرار عبر المسائي للخفر
  // أما «صباحي + خفر» بدون مسائي فهما شفتان منفصلان بينهما فجوة ولا يُثبت الصباحي حضور الخفر!
  if (prevShiftInfo.isMorning && prevShiftInfo.isEvening) {
    const hasMorningWindowPunch = prevDayPunches.some(
      (p) => p.baghdadMinutes >= rmWinMin && p.baghdadMinutes <= rmWinMax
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
    unscheduledNightPunch: false,
    allScheduledShiftsAbsent: false,
    shiftEarlyOutMins: 0,
    effectiveWorkedMins: null,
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
  approvedDuty?: {
    time_off_subtype?: string | null;
    destination?: string | null;
    leave_start_time?: string | null;
    leave_end_time?: string | null;
  } | null;
  /** زمنيات المناوب المعتمدة لهذا اليوم (D272) */
  approvedTimeOffs?: readonly ReportTimeOff[];
  dutyWindows?: ResolvedDutyWindows;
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
    approvedDuty = null,
    approvedTimeOffs = [],
  } = params;

  const dw: ResolvedDutyWindows = params.dutyWindows || shiftInfo?.dutyWindows || resolveEffectiveDutyWindows();
  const rmStart = dw.rosterMorningStartMinutes; // مثال: 510 (08:30)
  const rmWinMin = Math.max(0, rmStart - 120);
  // نافذة الحضور تمتد مع زمنية بداية الدوام المعتمدة حتى لا يُحسب المتأخر المرخّص غائباً
  const rmWinMax = rosterArrivalLimit(rmStart, approvedTimeOffs) + 120;
  const evStart = dw.eveningStartMinutes; // مثال: 870 (14:30)
  const evWinMin = Math.max(0, evStart - 120);
  const evWinMax = rosterArrivalLimit(evStart, approvedTimeOffs) + 120;
  const ngStart = dw.nightStartMinutes; // مثال: 1200 (20:00)
  const ngWinMin = Math.max(0, ngStart - 120);
  const ngWinMax = rosterArrivalLimit(ngStart, approvedTimeOffs) + 120;
  const ngEnd = dw.nightEndMinutes; // مثال: 480 (08:00)
  const ngEndStr = dw.nightEnd; // مثال: '08:00'
  const ngHandoverMax = dw.nightCheckoutEndMinutes; // مثال: 10:00

  const isShiftEndDuty = Boolean(approvedDuty && approvedDuty.time_off_subtype !== 'mid_shift');

  const realPunches = punchesByDate.get(dateStrKey) || [];
  const prevDateKey = shiftDateStr(dateStrKey, -1);
  const nextDateKey = shiftDateStr(dateStrKey, 1);
  const prevDayPunches = punchesByDate.get(prevDateKey) || [];
  const nextDayPunches = punchesByDate.get(nextDateKey) || [];

  const nowBaghdad = getBaghdadDateParts(new Date().toISOString());
  const todayBaghdadStr = nowBaghdad?.dateStr || format(new Date(), 'yyyy-MM-dd');
  const isPastDay = dateStrKey < todayBaghdadStr;
  const isToday = dateStrKey === todayBaghdadStr;
  const isRestOrHoliday = dayType === 'استراحة' || dayType.startsWith('عطلة') || dayType === 'تفرغ';
  const isRoster = Boolean(shiftInfo?.isRoster);
  const prevHadNight = Boolean(prevShiftInfo?.isRoster && prevShiftInfo?.isNight);
  const prevNightAttendanceProven = checkPrevNightAttendanceProven(prevShiftInfo, prevDayPunches, realPunches, dw);

  const audit = emptyAuditFlags();
  audit.prevNightAttendanceProven = prevNightAttendanceProven;

  if (compensatoryDay) {
    audit.isCompensatoryDay = true;
    audit.compensatoryWorkDate = compensatoryDay.compensated_work_date;
    audit.compensatoryReason = compensatoryDay.reason;
  }

  // ── جمع الصور الحقيقية لهذا اليوم فقط ──
  const snapshots: { url: string; time: string; timestamp?: string }[] = [];
  const seenUrls = new Set<string>();
  for (const p of realPunches) {
    if (p.snapshotUrl && !seenUrls.has(p.snapshotUrl)) {
      seenUrls.add(p.snapshotUrl);
      snapshots.push({ url: p.snapshotUrl, time: p.hhmm, timestamp: p.time });
    }
  }
  if (snapshots.length === 0 && baseRecord?.check_in_snapshot_url && realPunches.length > 0) {
    snapshots.push({ url: baseRecord.check_in_snapshot_url, time: realPunches[0].hhmm, timestamp: realPunches[0].time });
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
    // الشرط المزدوج للاستراحة المتكاملة: استراحة + (لا يسبقه خفر في الأمس أو كان غائباً عن خفر الأمس!)
    // إذا غاب عن خفر الأمس (prevNightAttendanceProven === false) فلا يُطالب بإغلاق الخفر وتُهمل أي بصمة صباحية كخروج خفر!
    if (!prevHadNight || !prevNightAttendanceProven) {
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

    // استراحة مسبوقة بخفر يوم أمس ثبت حضوره فعلاً (مثل السبت 5/12 بعد خفر الجمعة!)
    audit.isRosterAudit = true;
    // بصمة إغلاق خفر الأمس صباحاً (بعد 00:30 وحتى نهاية الخفر + ساعتين)
    const morningHandoverPunches = realPunches.filter(
      (p) => isNightHandoverMinute(p.baghdadMinutes, dw)
    );
    const laterRestPunches = realPunches.filter((p) => p.baghdadMinutes > ngHandoverMax);

    if (morningHandoverPunches.length > 0) {
      const lastHandover = morningHandoverPunches[morningHandoverPunches.length - 1];
      audit.handoverOutIso = lastHandover.time;
      const earlyHandover = rosterEarlyMinutes(lastHandover.baghdadMinutes, ngEnd, approvedTimeOffs);
      if (earlyHandover > 0) {
        audit.handoverEarlyMins = earlyHandover;
      } else {
        // نهاية الخفر حتى +2س: إغلاق سليم 100% بدون أي ملاحظة خطأ!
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
      // مثلاً بصمة منتصف ليل 00:01 بدون تسليم الخفر أو بصمة مسائية في الاستراحة
      const onlyMidnightPunches = realPunches.every((p) => p.baghdadMinutes <= 30);
      if (isPastDay) {
        // لم يُغلق خفر الأمس صباحاً -> حفظ كل البصمات الحقيقية تصاعدياً وحقن نهاية الخفر افتراضياً
        checkInIso = realPunches[0].time;
        proof1Iso = realPunches[1]?.time || null;
        proof2Iso = realPunches[2]?.time || null;
        proof3Iso = realPunches[3]?.time || null;
        proof4Iso = realPunches[4]?.time || null;
        checkOutIso = buildBaghdadIso(dateStrKey, ngEndStr);
        isVirtualCheckout = true;
        audit.isVirtualHandoverOut = true;
        audit.effectiveWorkedMins = 0;
        if (laterRestPunches.length > 0) {
          audit.isDocumentaryOnly = true;
        }
      } else {
        placeRealPunchesOnly(realPunches);
        if (onlyMidnightPunches) {
          // بصمة منتصف ليل اليوم الحالي (00:00..00:30) هي إثبات لخفر الأمس وليست دواماً في الاستراحة (لا تُحسب 23 ساعة عمل!)
          audit.effectiveWorkedMins = 0;
          audit.handoverPending = true;
        } else if (laterRestPunches.length > 0) {
          audit.isDocumentaryOnly = true;
        }
      }
    } else if (isPastDay) {
      // لم يبصم أي شيء في يوم الاستراحة رغم ثبوت حضوره خفر الأمس -> حقن نهاية الخفر افتراضياً
      checkOutIso = buildBaghdadIso(dateStrKey, ngEndStr);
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

  // ─── 3. يوم عمل لموظف مناوب (محرك نوافذ الشفتات ±2 ساعة وتصنيف الأدوار — D174) ───
  if (isRoster) {
    audit.isRosterAudit = true;

    const hasMorningShift = Boolean(shiftInfo.isMorning);
    const hasEveningShift = Boolean(shiftInfo.isEvening);
    const hasNightShift = Boolean(shiftInfo.isNight);

    // هل يترتب على اليوم إغلاق خفر الأمس؟ حصراً إذا كان الأمس خفر AND ثبت حضوره فعلاً AND اليوم ليس صباحياً!
    const requiresPrevNightHandover = prevHadNight && prevNightAttendanceProven && !hasMorningShift;

    if (n === 0) {
      // يوم بلا بصمات إطلاقاً: نضبط علامات الغياب بدقة حسب الشفتات المجدولة
      if (isPastDay) {
        if (hasMorningShift) audit.morningAbsent = true;
        if (hasEveningShift) audit.eveningAbsent = true;
        if (hasNightShift) audit.nightAbsent = true;
        const schedCnt = (hasMorningShift ? 1 : 0) + (hasEveningShift ? 1 : 0) + (hasNightShift ? 1 : 0);
        audit.allScheduledShiftsAbsent = schedCnt > 0;
      }
      // نفحص فقط إن كان مطالباً بإغلاق خفر أمس الثابت حضوره
      if (requiresPrevNightHandover && isPastDay) {
        checkOutIso = buildBaghdadIso(dateStrKey, ngEndStr);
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

    // أ) فحص إغلاق خفر الأمس صباحاً (نهاية الخفر) — حصراً إذا ثبت حضوره في خفر الأمس!
    let handoverOutMins: number | null = null;
    if (requiresPrevNightHandover) {
      const handoverPunches = realPunches.filter((p) => isNightHandoverMinute(p.baghdadMinutes, dw));
      if (handoverPunches.length > 0) {
        const lastH = handoverPunches[handoverPunches.length - 1];
        audit.handoverOutIso = lastH.time;
        handoverOutMins = lastH.baghdadMinutes;
        const earlyHandover = rosterEarlyMinutes(lastH.baghdadMinutes, ngEnd, approvedTimeOffs);
        if (earlyHandover > 0) {
          audit.handoverEarlyMins = earlyHandover;
        } else {
          audit.handoverValid = true;
        }
      } else if (isPastDay) {
        audit.isVirtualHandoverOut = true;
      }
    }

    // ب) فحص الشفت الصباحي للمناوب (من قالب «صباحي مناوب» في جداول العمل، مثال: 08:30 ± 2 ساعة = 06:30..10:30)
    let morningAttended = false;
    let morningStartPunch: ProjectedPunch | undefined;
    if (hasMorningShift) {
      if (prevNightAttendanceProven) {
        // استمرار مباشر من خفر الأمس المثبت حضوره للصباحي -> لا يُعد متأخراً على الصباحي
        morningAttended = true;
        morningStartPunch = realPunches.find((p) => p.baghdadMinutes >= rmWinMin && p.baghdadMinutes <= rmWinMax);
      } else {
        morningStartPunch = realPunches.find((p) => p.baghdadMinutes >= rmWinMin && p.baghdadMinutes <= rmWinMax);
        if (morningStartPunch) {
          morningAttended = true;
          audit.morningLateMins = rosterLateMinutes(morningStartPunch.baghdadMinutes, rmStart, approvedTimeOffs);
        } else if (isPastDay || (isToday && nowBaghdad && nowBaghdad.totalMinutes > rmWinMax)) {
          audit.morningAbsent = true;
        }
      }
    } else if (!requiresPrevNightHandover) {
      // ليس لديه شفت صباحي ولا يترتب عليه إغلاق خفر أمس -> أي بصمة صباحية شاردة بلا تكليف وتُهمل كلياً!
      const strayMorning = realPunches.some((p) => p.baghdadMinutes > 30 && p.baghdadMinutes < evWinMin);
      if (strayMorning) audit.unscheduledMorningPunch = true;
    }

    // ج) فحص الشفت المسائي للمناوب (من قالب «مسائي مناوبين» في جداول العمل، مثال: 14:30 ± 2 ساعة = 12:30..16:30)
    let eveningAttended = false;
    let eveningStartPunch: ProjectedPunch | undefined;
    if (hasEveningShift) {
      if (hasMorningShift && morningAttended) {
        // شفت صباحي متصل بمسائي -> الموظف حاضر ومستمر، فلا تُحسب بصمة الإثبات كتأخير مسائي!
        eveningAttended = true;
      } else {
        eveningStartPunch = realPunches.find((p) => p.baghdadMinutes >= evWinMin && p.baghdadMinutes <= evWinMax);
        if (eveningStartPunch) {
          eveningAttended = true;
          audit.eveningLateMins = rosterLateMinutes(eveningStartPunch.baghdadMinutes, evStart, approvedTimeOffs);
        } else if (isPastDay || (isToday && nowBaghdad && nowBaghdad.totalMinutes > evWinMax)) {
          audit.eveningAbsent = true;
        }
      }
    } else {
      // ليس لديه شفت مسائي -> أي بصمة في نطاق المسائي بلا صباحي حاضر = «حضور شفت مسائي بلا تكليف»
      if (!(hasMorningShift && morningAttended)) {
        const strayEvening = realPunches.some((p) => p.baghdadMinutes >= evWinMin && p.baghdadMinutes < ngWinMin);
        if (strayEvening) audit.unscheduledEveningPunch = true;
      }
    }

    // د) فحص شفت الخفر (من قالب «الخفر» في جداول العمل، مثال: 20:00 ± 2 ساعة = 18:00..22:00 + استثناء 22:01..00:30 = نقص بصمة حضور للخفر)
    let nightAttended = false;
    let nightStartPunch: ProjectedPunch | undefined;
    if (hasNightShift) {
      const hasDay1Midnight = realPunches.some((p) => p.baghdadMinutes >= 23 * 60 + 30);
      const hasDay2Midnight = nextDayPunches.some((p) => p.baghdadMinutes <= 30);
      midnightVerified = hasDay1Midnight || hasDay2Midnight;
      midnightVerifiedOnNextDay = !hasDay1Midnight && hasDay2Midnight;

      if (hasEveningShift && eveningAttended) {
        // خفر متصل بمسائي حضره الموظف -> يُعد حاضراً بالاستمرار ولا يحتاج بصمة بداية منفصلة عند بداية الخفر
        nightAttended = true;
      } else {
        // خفر وحيد (أو صباحي+خفر منفصلان، أو غاب عن المسائي قبله)
        nightStartPunch = realPunches.find((p) => p.baghdadMinutes >= ngWinMin && p.baghdadMinutes <= ngWinMax);
        if (nightStartPunch) {
          nightAttended = true;
          audit.nightLateMins = rosterLateMinutes(nightStartPunch.baghdadMinutes, ngStart, approvedTimeOffs);
        } else {
          // الاستثناء المعتمد: أي بصمة بعد نافذة الخفر حتى منتصف الليل (أو 00:00..00:30 التالي) = حاضر لكن نقص بصمة حضور للخفر
          const lateNightPresence =
            realPunches.some((p) => p.baghdadMinutes > ngWinMax) || hasDay2Midnight;
          if (lateNightPresence) {
            nightAttended = true;
            audit.nightMissingStartPunch = true;
          } else if (isPastDay || (isToday && nowBaghdad && nowBaghdad.totalMinutes > ngWinMax)) {
            audit.nightAbsent = true;
          }
        }
      }
    } else if (!eveningAttended && !morningAttended) {
      // ليس لديه خفر ولم يحضر صباحياً/مسائياً -> أي بصمة في نطاق الخفر = «حضور شفت خفر بلا تكليف»
      const strayNight = realPunches.some((p) => p.baghdadMinutes >= ngWinMin);
      if (strayNight) audit.unscheduledNightPunch = true;
    }

    // هل غاب عن كل الشفتات المكلّف بها اليوم (ولم يحضر أي شفت مجدول)؟
    const scheduledCount = (hasMorningShift ? 1 : 0) + (hasEveningShift ? 1 : 0) + (hasNightShift ? 1 : 0);
    const absentCount = (audit.morningAbsent ? 1 : 0) + (audit.eveningAbsent ? 1 : 0) + (audit.nightAbsent ? 1 : 0);
    audit.allScheduledShiftsAbsent = scheduledCount > 0 && absentCount === scheduledCount;

    // دالة مساعدة لتسكين كل البصمات الحقيقية في خانات الدخول والإثباتات 1..4 عند حقن بصمة خروج افتراضية في خانة «خروج»
    const placeAllRealBeforeVirtualOut = (punches: ProjectedPunch[], virtualOutIso: string) => {
      if (punches.length === 0) {
        checkOutIso = virtualOutIso;
        return;
      }
      checkInIso = punches[0].time;
      proof1Iso = punches[1]?.time || null;
      proof2Iso = punches[2]?.time || null;
      proof3Iso = punches[3]?.time || null;
      proof4Iso = punches[4]?.time || null;
      checkOutIso = virtualOutIso;
    };

    // هـ) تسكين الخانات الست بترتيب تصاعدي صارم + قرار البصمة الافتراضية بناءً على البصمات المنتمية للشفتات الفعلية فقط!
    const anyTodayShiftAttended = morningAttended || eveningAttended || nightAttended;

    if (audit.allScheduledShiftsAbsent) {
      // غائب عن كافة الشفتات المكلّف بها: نعرض البصمات الشاردة للشفافية فقط، وبصمة إغلاق خفر الأمس في خانة الخروج!
      if (requiresPrevNightHandover && audit.handoverOutIso && n === 1) {
        checkInIso = null;
        checkOutIso = audit.handoverOutIso;
        audit.effectiveWorkedMins = handoverOutMins ?? 0;
      } else {
        placeRealPunchesOnly(realPunches);
        audit.effectiveWorkedMins = requiresPrevNightHandover && handoverOutMins !== null ? handoverOutMins : 0;
      }
      if (audit.isVirtualHandoverOut && !checkOutIso) {
        checkOutIso = buildBaghdadIso(dateStrKey, ngEndStr);
        isVirtualCheckout = true;
      }
    } else if (requiresPrevNightHandover && !anyTodayShiftAttended) {
      // يوم ثنائي المرحلة (خفر أمس + مسائي/خفر اليوم): أنهى خفر الأمس صباحاً وشفت اليوم لم يبدأ أو لم تنتهِ نافذته بعد!
      // نمنع اعتبار بصمة 08:03 دخولاً مفتوحاً يراكم ساعات طوال النهار أو يظهره «قيد الدوام»!
      audit.awaitingTodayShift = true;
      audit.todayShiftStartLabel = hasEveningShift ? dw.eveningStart : dw.nightStart;
      if (audit.handoverOutIso && n === 1) {
        checkInIso = null;
        checkOutIso = audit.handoverOutIso;
      } else {
        placeRealPunchesOnly(realPunches);
      }
      audit.effectiveWorkedMins = handoverOutMins !== null ? handoverOutMins : 0;
    } else if (hasNightShift && nightAttended) {
      const hasDay1Midnight = realPunches.some((p) => p.baghdadMinutes >= 23 * 60 + 30);
      const midnightDeadlinePassed =
        dateStrKey < shiftDateStr(todayBaghdadStr, -1) ||
        (dateStrKey === shiftDateStr(todayBaghdadStr, -1) && (nowBaghdad ? nowBaghdad.totalMinutes > 35 : true));

      // تحديد دقيقة بدء أول شفت حاضر فعلياً في اليوم (لاستبعاد البصمات الشاردة/التسليم من الصافي)
      let firstShiftStartMins: number | null = null;
      if (morningAttended) {
        firstShiftStartMins = morningStartPunch ? morningStartPunch.baghdadMinutes : rmStart;
      } else if (eveningAttended) {
        firstShiftStartMins = eveningStartPunch ? eveningStartPunch.baghdadMinutes : evStart;
      } else if (nightAttended) {
        const lateNightFirst = realPunches.find((p) => p.baghdadMinutes > ngWinMax);
        firstShiftStartMins = nightStartPunch
          ? nightStartPunch.baghdadMinutes
          : (lateNightFirst ? lateNightFirst.baghdadMinutes : ngStart);
      }
      const prevHandoverCredit = requiresPrevNightHandover && handoverOutMins !== null ? handoverOutMins : 0;

      if (hasDay1Midnight) {
        placeRealPunchesOnly(realPunches);
        const endMins = realPunches[n - 1].baghdadMinutes;
        if (firstShiftStartMins !== null) {
          audit.effectiveWorkedMins = prevHandoverCredit + Math.max(0, endMins - firstShiftStartMins);
        }
      } else if (midnightVerifiedOnNextDay) {
        checkInIso = realPunches[0].time;
        const middles = realPunches.slice(1);
        proof1Iso = middles[0]?.time || null;
        proof2Iso = middles[1]?.time || null;
        proof3Iso = middles[2]?.time || null;
        proof4Iso = middles[3]?.time || null;
        checkOutIso = null;
        if (firstShiftStartMins !== null) {
          audit.effectiveWorkedMins = prevHandoverCredit + Math.max(0, 24 * 60 - firstShiftStartMins);
        }
      } else {
        if (midnightDeadlinePassed) {
          placeAllRealBeforeVirtualOut(realPunches, buildBaghdadIso(dateStrKey, '23:59'));
          isVirtualCheckout = true;
          isMidnightVirtual = true;
          if (firstShiftStartMins !== null) {
            audit.effectiveWorkedMins = prevHandoverCredit + Math.max(0, 23 * 60 + 59 - firstShiftStartMins);
          }
        } else {
          checkInIso = realPunches[0].time;
          const middles = realPunches.slice(1);
          proof1Iso = middles[0]?.time || null;
          proof2Iso = middles[1]?.time || null;
          proof3Iso = middles[2]?.time || null;
          proof4Iso = middles[3]?.time || null;
          checkOutIso = null;
          if (prevHandoverCredit > 0 && firstShiftStartMins !== null && nowBaghdad) {
            audit.effectiveWorkedMins = prevHandoverCredit + Math.max(0, nowBaghdad.totalMinutes - firstShiftStartMins);
          }
        }
      }
    } else {
      // شفت صباحي أو مسائي أو صباحي+مسائي للمناوب (أو صباحي+خفر وغاب عن الخفر!)
      // نحدد بدقة بداية ونهاية الشفت الحاضر الفعلي (منفصلاً تماماً عن أي بصمة شاردة مثل 06:08 أو تسليم خفر الأمس!)
      const activeShiftStartMins = morningAttended
        ? (morningStartPunch ? morningStartPunch.baghdadMinutes : rmStart)
        : (eveningStartPunch ? eveningStartPunch.baghdadMinutes : evStart);

      // آخر شفت غير خفري حُضر فعلاً يحدد وقت النهاية المعتمد (لا نأخذ نهاية الخفر لو غاب عن الخفر!)
      const activeShiftExpectedOutStr = eveningAttended
        ? dw.eveningEnd
        : (!hasNightShift && shiftInfo?.expectedOut && shiftInfo.expectedOut !== ngEndStr
            ? shiftInfo.expectedOut
            : dw.rosterMorningEnd);
      const [outHH, outMM] = activeShiftExpectedOutStr.split(':').map(Number);
      const activeShiftExpectedOutMins =
        (Number.isFinite(outHH) ? outHH : 14) * 60 + (Number.isFinite(outMM) ? outMM : 30);

      // نبحث عن بصمة خروج حقيقية تابعة للشفت نفسه: يجب أن تأتي بعد بداية الشفت الفعلي بـ 15 دقيقة على الأقل
      // (هذا يمنع اعتبار بصمة 13:30 التي هي دخول المسائي، أو بصمة مكررة خلال دقيقتين، كبصمة خروج!)
      const shiftExitCandidates = realPunches.filter(
        (p) => p.baghdadMinutes >= activeShiftStartMins + 15
      );
      const realShiftExit = shiftExitCandidates.length > 0
        ? shiftExitCandidates[shiftExitCandidates.length - 1]
        : null;

      if (realShiftExit) {
        // يوجد بصمة خروج حقيقية لهذا الشفت
        placeRealPunchesOnly(realPunches);
        audit.effectiveWorkedMins = Math.max(0, realShiftExit.baghdadMinutes - activeShiftStartMins);
        if (!isShiftEndDuty) {
          audit.shiftEarlyOutMins = rosterEarlyMinutes(realShiftExit.baghdadMinutes, activeShiftExpectedOutMins, approvedTimeOffs);
        }
      } else if (isPastDay) {
        if (isShiftEndDuty) {
          // واجب رسمي (نهاية الدوام): معفى من بصمة نهاية الدوام بلا بصمة افتراضية حمراء ولا خروج مبكر
          placeRealPunchesOnly(realPunches);
          audit.effectiveWorkedMins = Math.max(0, activeShiftExpectedOutMins - activeShiftStartMins);
        } else {
          // حضر الشفت (مثلاً تجريبي 1 حضر المسائي 13:30) ولم يبصم خروجاً بعده إطلاقاً ->
          // توضع كل البصمات الحقيقية تصاعدياً (06:08 ثم 13:30) وتُحقن البصمة الافتراضية (20:00) في خانة «خروج»!
          placeAllRealBeforeVirtualOut(realPunches, buildBaghdadIso(dateStrKey, activeShiftExpectedOutStr));
          isVirtualCheckout = true;
          audit.effectiveWorkedMins = Math.max(0, activeShiftExpectedOutMins - activeShiftStartMins);
        }
      } else {
        // اليوم الحالي (لا يزال قيد الدوام ولم يخرج بعد)
        checkInIso = realPunches[0].time;
        proof1Iso = realPunches[1]?.time || null;
        proof2Iso = realPunches[2]?.time || null;
        proof3Iso = realPunches[3]?.time || null;
        proof4Iso = realPunches[4]?.time || null;
        checkOutIso = null;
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
  if (n === 1 && isPastDay && !isShiftEndDuty) {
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
