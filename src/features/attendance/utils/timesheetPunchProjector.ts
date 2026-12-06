/**
 * timesheetPunchProjector.ts
 * محرك إسقاط البصمات اليومي الحتمي للتقارير المتقدمة وPDF (النواة المعمارية: FE-ATT-01)
 *
 * الضوابط الصارمة:
 * 1. الحد القاطع لليوم التقويمي هو الساعة 00:00 بتوقيت بغداد (Asia/Baghdad = UTC+3):
 *    آخر بصمة مسموحة في أي يوم هي 23:59، وأي بصمة عند 00:00 فما فوق تُرحَّل حتمياً لليوم التالي كأول بصمة.
 * 2. إسقاط جميع البصمات الحقيقية لليوم بترتيب زمني تصاعدي على الخانات الست (دخول | إثبات 1..4 | خروج)
 *    حتى تتطابق الصور المعروضة 1:1 مع التوقيتات الظاهرة في الجدول دون إخفاء أي بصمة وسطية.
 * 3. معالجة شفت الخفر المتصل عبر منتصف الليل: نافذة منتصف الليل هي ساعة كاملة (23:30–00:30) ببصمة واحدة؛
 *    - إن وُجدت قبل 00:00 تُلحق باليوم الأول (الخميس).
 *    - إن وُجدت بعد 00:00 تُلحق باليوم الثاني (الجمعة) ويتصل الدوام دون حقن بصمة افتراضية.
 *    - إن فُقدت طوال الساعة (23:30–00:30) تُحقن بصمة منتصف الليل افتراضية (23:59 حمراء) في اليوم الأول.
 * 4. منع تسرب صور التعافي (recovery snapshots) إلى خانة الخروج الافتراضي.
 */

import { format, parseISO, isValid } from 'date-fns';

export interface ProjectedPunch {
  time: string; // ISO string
  baghdadDate: string; // YYYY-MM-DD in Asia/Baghdad
  baghdadMinutes: number; // 0..1439 in Asia/Baghdad
  hhmm: string; // HH:mm in Asia/Baghdad
  snapshotUrl?: string;
  location?: string;
  deviceId?: string;
  verifiedByBiometric?: boolean;
  notes?: string;
}

export interface DayPunchProjection {
  /** جميع البصمات الحقيقية لهذا اليوم التقويمي مرتبة تصاعدياً (00:00..23:59 بغداد) */
  realPunches: ProjectedPunch[];
  /** جميع الصور الحقيقية لهذا اليوم فقط (بلا صور افتراضية أو صور أيام أخرى) */
  snapshots: { url: string; time: string }[];
  /** الخانات الست المعروضة في الجدول */
  checkInIso: string | null;
  proof1Iso: string | null;
  proof2Iso: string | null;
  proof3Iso: string | null;
  proof4Iso: string | null;
  checkOutIso: string | null;
  /** أعلام الحالة البنيوية للخروج ومنتصف الليل */
  isVirtualCheckout: boolean;
  isMidnightVirtual: boolean;
  midnightVerified: boolean;
  midnightVerifiedOnNextDay: boolean;
  hasOverflowPunches: boolean;
  totalRealPunchCount: number;
}

/**
 * استخراج التاريخ والساعة والدقيقة بتوقيت بغداد الثابت (UTC+3) من أي نص ISO
 */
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
    const baghdadMs = epochMs + 3 * 3600 * 1000;
    const bd = new Date(baghdadMs);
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

/**
 * بناء تاريخ YYYY-MM-DD ليوم تالٍ أو سابق
 */
export function shiftDateStr(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

/**
 * إنشاء نص ISO لوقت محدد بتوقيت بغداد
 */
export function buildBaghdadIso(dateStr: string, hhmm: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const utcMs = Date.UTC(y, m - 1, d, hh || 0, mm || 0, 0, 0) - 3 * 3600 * 1000;
  return new Date(utcMs).toISOString();
}

/**
 * استخراج جميع البصمات الحقيقية للموظف وتجميعها حسب التاريخ التقويمي الفعلي بتوقيت بغداد (00:00..23:59)
 * يُصلح بأثر رجعي أي بصمات بعد 00:00 (مثل 00:09 أو 00:40 أو 08:00) كانت عالقة في سجل اليوم السابق!
 */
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
        // إرفاق صورة الدخول إن لم تكن محفوظة داخل عنصر raw_punches الأول
        let snap = typeof p.snapshot_url === 'string' && p.snapshot_url ? p.snapshot_url : undefined;
        if (!snap && idx === 0 && rec.check_in_snapshot_url) {
          snap = rec.check_in_snapshot_url;
        }
        // لا نُرفق check_out_snapshot_url أبداً إذا كان الخروج افتراضياً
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
      // سجل قديم جداً بدون raw_punches: نقرأ الأعمدة المباشرة (مع تجاهل الخروج الافتراضي)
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

  // فرز تصاعدي وإزالة التكرار لنفس اللحظة (≤ 10 ثوانٍ) مع الحفاظ على الصورة الأفضل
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
 * إسقاط بصمات يوم واحد على الخانات الست بدقة 100% وفق قواعد اليوم الاعتيادي وقواعد شفت الخفر
 */
export function projectDayPunches(params: {
  dateStrKey: string;
  currentDateObj: Date;
  dayType: string;
  shiftInfo: any;
  prevShiftInfo?: any;
  punchesByDate: Map<string, ProjectedPunch[]>;
  baseRecord?: any;
}): DayPunchProjection {
  const { dateStrKey, currentDateObj, dayType, shiftInfo, prevShiftInfo, punchesByDate, baseRecord } = params;

  const realPunches = punchesByDate.get(dateStrKey) || [];
  const nextDateKey = shiftDateStr(dateStrKey, 1);
  const nextDayPunches = punchesByDate.get(nextDateKey) || [];

  const nowBaghdad = getBaghdadDateParts(new Date().toISOString());
  const todayBaghdadStr = nowBaghdad?.dateStr || format(new Date(), 'yyyy-MM-dd');
  const isPastDay = dateStrKey < todayBaghdadStr;
  const isRestOrHoliday = dayType === 'استراحة' || dayType.startsWith('عطلة') || dayType === 'تفرغ';

  const isNightStartDay = Boolean(shiftInfo?.isRoster && shiftInfo?.isNight);
  const isContinuationFromPrevNight = Boolean(prevShiftInfo?.isRoster && prevShiftInfo?.isNight);

  // جمع الصور الحقيقية لهذا اليوم فقط (من البصمات الحقيقية حصراً — لا تسريب من الخروج الافتراضي)
  const snapshots: { url: string; time: string }[] = [];
  const seenUrls = new Set<string>();
  for (const p of realPunches) {
    if (p.snapshotUrl && !seenUrls.has(p.snapshotUrl)) {
      seenUrls.add(p.snapshotUrl);
      snapshots.push({ url: p.snapshotUrl, time: p.hhmm });
    }
  }
  // في السجلات الأرشيفية القديمة التي تحوي check_in_snapshot_url فقط ولم تُدرج في raw_punches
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

  if (n === 0) {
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
      totalRealPunchCount: 0,
    };
  }

  if (isNightStartDay) {
    // ─── يوم شفت خفر يمتد عبر منتصف الليل (00:00) إلى اليوم التالي ───
    // فحص نافذة منتصف الليل (ساعة كاملة: 23:30..23:59 في اليوم الأول أو 00:00..00:30 في اليوم الثاني)
    const hasDay1Midnight = realPunches.some((p) => p.baghdadMinutes >= 23 * 60 + 30);
    const hasDay2Midnight = nextDayPunches.some((p) => p.baghdadMinutes <= 30);
    midnightVerified = hasDay1Midnight || hasDay2Midnight;
    midnightVerifiedOnNextDay = !hasDay1Midnight && hasDay2Midnight;

    // هل انتهت مهلة نافذة منتصف الليل (00:30 من اليوم التالي بتوقيت بغداد)؟
    const midnightDeadlinePassed =
      dateStrKey < shiftDateStr(todayBaghdadStr, -1) ||
      (dateStrKey === shiftDateStr(todayBaghdadStr, -1) && (nowBaghdad ? nowBaghdad.totalMinutes > 35 : true));

    checkInIso = realPunches[0].time;

    if (hasDay1Midnight) {
      // آخر بصمة في اليوم الأول هي بصمة منتصف الليل (23:30..23:59) -> تسكن خانة الخروج
      if (n >= 2) {
        checkOutIso = realPunches[n - 1].time;
        const middles = realPunches.slice(1, n - 1);
        proof1Iso = middles[0]?.time || null;
        proof2Iso = middles[1]?.time || null;
        proof3Iso = middles[2]?.time || null;
        proof4Iso = middles[3]?.time || null;
      }
    } else if (hasDay2Midnight) {
      // بصمة منتصف الليل وُضعت بعد 00:00 (00:00..00:30) وتظهر في اليوم التالي -> الشفت متصل بلا بصمة افتراضية!
      const middles = realPunches.slice(1);
      proof1Iso = middles[0]?.time || null;
      proof2Iso = middles[1]?.time || null;
      proof3Iso = middles[2]?.time || null;
      proof4Iso = middles[3]?.time || null;
      // لا نضع بصمة افتراضية في خانة خروج اليوم الأول لأن الاتصال متحقق في اليوم الثاني
      checkOutIso = null;
    } else {
      // لم يضع بصمة في نافذة 23:30..00:30 إطلاقاً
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
    // ─── يوم اعتيادي / صباحي / مسائي / خاص / يوم ثانٍ لاستكمال الخفر ───
    checkInIso = realPunches[0].time;

    if (n === 1) {
      // بصمة واحدة فقط طوال اليوم
      // في اليوم الثاني لاستكمال الخفر إذا كانت البصمة الوحيدة صباحية في نافذة التسليم (06:00..10:00) فهي تسليم الخفر،
      // أما إذا كانت بصمة منتصف ليل (00:00..00:30) ولم يبصم تسليم الصباح في يوم ماضٍ -> خروج افتراضي عند نهاية الشفت
      const onlyPunchMins = realPunches[0].baghdadMinutes;
      const isNightHandoverOnly =
        isContinuationFromPrevNight &&
        isRestOrHoliday &&
        onlyPunchMins >= 5 * 60 &&
        onlyPunchMins <= 11 * 60;

      if (isNightHandoverOnly) {
        checkOutIso = realPunches[0].time;
      } else if (isPastDay && !isRestOrHoliday) {
        const fallbackOut = shiftInfo?.expectedOut || '15:00';
        checkOutIso = buildBaghdadIso(dateStrKey, fallbackOut);
        isVirtualCheckout = true;
      } else if (isPastDay && isContinuationFromPrevNight) {
        checkOutIso = buildBaghdadIso(dateStrKey, '08:00');
        isVirtualCheckout = true;
      }
    } else if (n === 2) {
      checkOutIso = realPunches[1].time;
    } else {
      // 3 بصمات فأكثر: الأولى دخول، الأخيرة خروج، والوسطى في إثبات 1..4 بترتيب زمني تصاعدي صارم
      checkOutIso = realPunches[n - 1].time;
      const middles = realPunches.slice(1, n - 1);
      proof1Iso = middles[0]?.time || null;
      proof2Iso = middles[1]?.time || null;
      proof3Iso = middles[2]?.time || null;
      proof4Iso = middles[3]?.time || null;
    }
  }

  // استشعار البصمة الافتراضية المخزنة تاريخياً إذا لم تكن هناك بصمة خروج حقيقية
  if (!checkOutIso && baseRecord?.check_out_is_virtual && isPastDay && !isNightStartDay) {
    const fallbackOut = shiftInfo?.expectedOut || '15:00';
    checkOutIso = buildBaghdadIso(dateStrKey, fallbackOut);
    isVirtualCheckout = true;
  }

  // التأكد أن currentDateObj غير مستخدم بشكل خاطئ (للتوافق المستقبلي)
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
  };
}

/**
 * إنشاء نسخة سجل افتراضية متسقة لليوم (Projected Record) تُمرَّر لحساب الصافي والنقص والحالة والملاحظات
 */
export function buildProjectedRecord(baseRecord: any, projection: DayPunchProjection, dateStrKey: string): any {
  const merged = {
    ...(baseRecord || {}),
    _isEmpty: projection.totalRealPunchCount === 0,
    _projectedDateKey: dateStrKey,
    _projection: projection,
    check_in: projection.checkInIso,
    time_leave_out: projection.proof1Iso,
    time_leave_return: projection.proof2Iso,
    time_leave_out_2: projection.proof3Iso,
    time_leave_return_2: projection.proof4Iso,
    check_out: projection.checkOutIso,
    check_out_is_virtual: projection.isVirtualCheckout,
    _isMidnightVirtual: projection.isMidnightVirtual,
    _midnightVerifiedOnNextDay: projection.midnightVerifiedOnNextDay,
    check_in_snapshot_url: projection.snapshots[0]?.url || (projection.totalRealPunchCount > 0 ? baseRecord?.check_in_snapshot_url : null) || null,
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

  return merged;
}
