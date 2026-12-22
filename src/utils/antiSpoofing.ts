// D264. A repeated position calls for a fresh measurement, not an accusation.
export interface LocationTelemetryResult {
  latitude: number;
  longitude: number;
  accuracy: number;
  altitude?: number | null;
  speed?: number | null;
  heading?: number | null;
  source: 'gps_satellite' | 'network_estimate' | 'desktop_pc';
  isAccuracyValid: boolean;
  confirmation: 'not_required' | 'confirmed' | 'retried';
  isDesktop: boolean;
  trustScore: number; // 0 - 100
  warningMessage?: string;
  sourceLabelAr: string;
}

// الحد الأقصى المسموح به لهامش الخطأ (بالأمتار) لاعتبار الموقع قادماً من GPS دقيق
export const MAX_ACCEPTABLE_ACCURACY_METERS = 65;

/**
 * فحص ما إذا كان المتصفح يعمل على حاسوب مكتبي أو لابتوب
 */
export function isDesktopDevice(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent.toLowerCase();
  const isMobileUA = /android|webos|iphone|ipad|ipod|blackberry|iemobile|opera mini/i.test(ua);
  const hasTouchScreen = navigator.maxTouchPoints > 1;
  const isMobileScreen = window.innerWidth <= 768;
  
  return !isMobileUA && (!hasTouchScreen || !isMobileScreen);
}

/**
 * فحص سلامة دالة المتصفح الأصلية للتأكد من عدم استبدالها بإضافة أو سكريبت
 */
export function checkPrototypeIntegrity(): boolean {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return false;
  
  try {
    const fnString = Function.prototype.toString.call(navigator.geolocation.getCurrentPosition);
    // الدوال الأصلية في المتصفح تحتوي دائماً على [native code]
    const isNative = fnString.includes('[native code]') || fnString.includes('getCurrentPosition()');
    return isNative;
  } catch {
    return false;
  }
}


const locationErrors = {
  G01: 'السماح بالموقع متوقف. فعّل إذن الموقع الدقيق للتطبيق.',
  G02: 'تعذّر الحصول على الموقع. فعّل خدمة الموقع ثم حدّثه.',
  G03: 'انتهت مهلة تحديد الموقع. اضغط «تحديث الموقع».',
  G04: 'يتطلب تحديد الموقع اتصالاً آمناً. افتح الرابط الرسمي عبر HTTPS.',
  G05: 'تعذّر التحقق من خدمة الموقع في المتصفح. أعد فتح التطبيق.',
  G06: 'لم نحصل على قراءة حديثة. اضغط «تحديث الموقع».',
  G07: 'تكررت قراءة الموقع ولم يتأكد القياس. فعّل الموقع الدقيق واضغط «تحديث الموقع».',
  G08: 'لم تكتمل قراءة التأكيد. اضغط «تحديث الموقع».',
  G09: 'قراءة الموقع غير صالحة. تَحقّق من إعدادات الموقع.',
  G10: 'تعذّر جلب نطاق العمل. تحقق من الاتصال ثم حدّث الموقع.',
  G11: 'لا يوجد موقع معتمد مرتبط بحسابك. راجع مسؤول البصمة.',
  G12: 'اختلف نطاق العمل بين القراءتين. اضغط «تحديث الموقع».',
  G13: 'تراجعت دقة قراءة التأكيد. فعّل الموقع الدقيق ثم حدّثه.',
  G14: 'تعذّر التأكد من حداثة الموقع عند الإرسال. حدّث الموقع ثم أعد المحاولة.',
};
export type LocationFailure = keyof typeof locationErrors;

export class LocationCheckError extends Error {
  readonly reason: LocationFailure;
  constructor(reason: LocationFailure) {
    super(locationErrors[reason]);
    this.reason = reason;
  }
}

export function locationFailureMessage(error: unknown): string {
  const reason = error instanceof LocationCheckError ? error.reason : browserFailure(error);
  return `[${reason}] ${locationErrors[reason]} إذا استمر التعذّر، توجّه إلى جهاز البصمة الطرفي.`;
}

function browserFailure(error: unknown): LocationFailure {
  const code = (error as {code?: number} | null)?.code;
  return code === 1 ? 'G01' : code === 3 ? 'G03' : 'G02';
}

function requireFresh(position: GeolocationPosition): void {
  const { latitude, longitude, accuracy } = position.coords;
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
      !Number.isFinite(longitude) || Math.abs(longitude) > 180 ||
      !Number.isFinite(accuracy) || accuracy <= 0) throw new LocationCheckError('G09');
  const age = Date.now() - position.timestamp;
  if (!Number.isFinite(age) || age < -1000 || age > 15_000) throw new LocationCheckError('G06');
}

// Bound the wait even if a browser ignores its own geolocation timeout.
function readConfirmation(timeout: number): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new LocationCheckError('G08')), timeout);
    try {
      navigator.geolocation.getCurrentPosition(
        pos => { clearTimeout(timer); resolve(pos); },
        err => {
          clearTimeout(timer);
          reject(new LocationCheckError(err.code === 1 ? 'G01' : 'G08'));
        },
        { enableHighAccuracy: true, timeout, maximumAge: 0 }
      );
    } catch {
      clearTimeout(timer);
      reject(new LocationCheckError('G08'));
    }
  });
}

async function confirmPosition(initial: GeolocationPosition) {
  // Two samples on the fast path. Only repeated fixes get a third sample.
  let previous = initial;
  for (const retry of [false, true]) {
    await new Promise(resolve => setTimeout(resolve, retry ? 650 : 350));
    const next = await readConfirmation(retry ? 1300 : 2300);
    requireFresh(next);
    if (!checkPrototypeIntegrity()) throw new LocationCheckError('G05');
    if (next.coords.accuracy > 20) throw new LocationCheckError('G13');
    const newer = next.timestamp > previous.timestamp;
    const changed = next.coords.latitude !== initial.coords.latitude || next.coords.longitude !== initial.coords.longitude;
    if (newer && changed) return { position: next, retry };
    if (retry) throw new LocationCheckError(newer ? 'G07' : 'G06');
    if (newer) previous = next;
  }
  throw new LocationCheckError('G08');
}

export async function analyzeLocationTelemetry(initial: GeolocationPosition) {
  if (!checkPrototypeIntegrity()) throw new LocationCheckError('G05');
  requireFresh(initial);
  const isDesktop = isDesktopDevice();
  const result = !isDesktop && initial.coords.accuracy < 10 ? await confirmPosition(initial) : null;
  const position = result?.position ?? initial;
  const { latitude, longitude, accuracy, altitude, speed, heading } = position.coords;
  const isAccuracyValid = accuracy <= MAX_ACCEPTABLE_ACCURACY_METERS;
  const telemetry: LocationTelemetryResult = {
    latitude, longitude, altitude, speed, heading, accuracy: Math.round(accuracy),
    isAccuracyValid, isDesktop,
    confirmation: !result ? 'not_required' : result.retry ? 'retried' : 'confirmed',
    source: isDesktop ? 'desktop_pc' : isAccuracyValid ? 'gps_satellite' : 'network_estimate',
    sourceLabelAr: isDesktop ? 'كمبيوتر مكتبي' : isAccuracyValid ? 'قراءة موقع الهاتف' : 'تقدير تقريبي للموقع',
    trustScore: isDesktop ? 70 : isAccuracyValid ? 100 : 60,
  };
  return { initial, position, telemetry };
}
