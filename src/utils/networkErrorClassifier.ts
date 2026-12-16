export interface ClassifiedAuthError {
  code: string;
  message: string;
  retryable: boolean;
  isNetwork: boolean;
}

interface NetworkInfoLike {
  effectiveType?: string;
  rtt?: number;
  downlink?: number;
  type?: string;
}

function getConnectionInfo(): NetworkInfoLike | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & {
    connection?: NetworkInfoLike;
    mozConnection?: NetworkInfoLike;
    webkitConnection?: NetworkInfoLike;
  };
  return nav.connection || nav.mozConnection || nav.webkitConnection || null;
}

function describeLocalLink(): string {
  const conn = getConnectionInfo();
  if (!conn) return 'شبكة الإنترنت (واي فاي أو بيانات الهاتف)';
  if (conn.type === 'wifi') return 'شبكة الواي فاي (Wi-Fi)';
  if (conn.type === 'cellular') return 'بيانات شريحة الهاتف (GSM)';
  return 'شبكة الإنترنت (واي فاي أو بيانات الهاتف)';
}

function isLocallyWeakSignal(): boolean {
  const conn = getConnectionInfo();
  if (!conn) return false;
  if (conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g') return true;
  if (typeof conn.rtt === 'number' && conn.rtt >= 1000) return true;
  if (typeof conn.downlink === 'number' && conn.downlink > 0 && conn.downlink < 0.4) return true;
  return false;
}

function extractHttpStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const e = err as Record<string, unknown>;
  const raw = e.status ?? e.statusCode ?? e.code;
  if (typeof raw === 'number' && raw >= 100 && raw <= 599) return raw;
  if (typeof raw === 'string' && /^\d{3}$/.test(raw)) return Number(raw);
  const msg = String(e.message || '');
  const match = msg.match(/\b(400|401|403|429|499|500|502|503|504)\b/);
  return match ? Number(match[1]) : null;
}

export function classifyAuthError(err: unknown, stage: 'profile' | 'auth'): ClassifiedAuthError {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      code: 'NET-OFFLINE',
      message: 'جهازك غير متصل بالإنترنت حالياً. يرجى تفعيل الواي فاي أو بيانات الهاتف ثم إعادة المحاولة.',
      retryable: false,
      isNetwork: true,
    };
  }

  const msg = String((err as { message?: unknown })?.message || err || '');
  const lower = msg.toLowerCase();
  const status = extractHttpStatus(err);

  if (lower.includes('blocked') || status === 429 || lower.includes('rate limit') || lower.includes('too many')) {
    return {
      code: 'HTTP-429',
      message: 'تم تجاوز الحد المسموح من المحاولات المؤقتة. يرجى الانتظار 15 دقيقة أو مراجعة المشرف.',
      retryable: false,
      isNetwork: false,
    };
  }

  if (lower.includes('invalid login credentials')) {
    return {
      code: 'AUTH-CRED',
      message: 'اسم المستخدم أو كلمة المرور غير صحيحة.',
      retryable: false,
      isNetwork: false,
    };
  }

  if (status === 504 || lower.includes('gateway timeout')) {
    return {
      code: 'HTTP-504',
      message: 'تأخر رد الخادم عبر البوابة (504). يرجى إعادة المحاولة بعد لحظات.',
      retryable: true,
      isNetwork: true,
    };
  }

  if (status === 503 || lower.includes('service unavailable')) {
    return {
      code: 'HTTP-503',
      message: 'خدمة الخادم مشغولة مؤقتاً أو في صيانة لحظية (503). يرجى المحاولة بعد قليل.',
      retryable: true,
      isNetwork: true,
    };
  }

  if (status === 502 || lower.includes('bad gateway')) {
    return {
      code: 'HTTP-502',
      message: 'انقطاع مؤقت في الربط بين البوابة والخادم الخلفي (502). يرجى المحاولة بعد لحظات.',
      retryable: true,
      isNetwork: true,
    };
  }

  if (status === 500) {
    return {
      code: 'HTTP-500',
      message: 'حدث خطأ داخلي في خدمة المصادقة بالخادم (500). يرجى إبلاغ الدعم الفني.',
      retryable: false,
      isNetwork: false,
    };
  }

  if (status === 499) {
    return {
      code: 'HTTP-499',
      message: 'انقطع الاتصال قبل اكتمال استلام الرد (499) بسبب تذبذب الشبكة. يرجى إعادة المحاولة.',
      retryable: true,
      isNetwork: true,
    };
  }

  if (status === 403) {
    return {
      code: 'HTTP-403',
      message: 'تم رفض الطلب من جدار الحماية أو لعدم الصلاحية (403). يرجى إبلاغ الدعم الفني.',
      retryable: false,
      isNetwork: false,
    };
  }

  if (status === 401) {
    return {
      code: 'HTTP-401',
      message: 'تعذر التحقق من صلاحية الجلسة أو بيانات الاعتماد (401). أعد إدخال كلمة المرور.',
      retryable: false,
      isNetwork: false,
    };
  }

  if (status === 400) {
    return {
      code: 'HTTP-400',
      message: stage === 'auth'
        ? 'بيانات الدخول غير صحيحة أو غير مطابقة (400).'
        : 'صيغة طلب التحقق غير مقبولة (400). يرجى تحديث الصفحة والمحاولة مجدداً.',
      retryable: false,
      isNetwork: false,
    };
  }

  if (lower.includes('unexpected token <') || lower.includes('<!doctype') || lower.includes('<html') || lower.includes("unexpected token '<'")) {
    return {
      code: 'WAF-HTML',
      message: 'اعترضت بوابة الحماية (WAF) أو الوسيط الاتصال وأرجعت صفحة غير متوقعة. يرجى الانتظار قليلاً ثم المحاولة.',
      retryable: true,
      isNetwork: true,
    };
  }

  if (lower.includes('json') || lower.includes('unexpected end') || lower.includes('unexpected token')) {
    return {
      code: 'API-JSON',
      message: 'وصلت استجابة غير مكتملة من البوابة بسبب تقطع لحظي في البيانات. يرجى إعادة المحاولة.',
      retryable: true,
      isNetwork: true,
    };
  }

  if (lower.includes('timeout') || lower.includes('aborted') || lower.includes('وقتاً أطول') || lower.includes('وقتاً طويلاً')) {
    return {
      code: 'NET-TIMEOUT',
      message: `انتهت مهلة الاتصال بسبب بطء شديد في ${describeLocalLink()} أو ازدحام مؤقت. يرجى المحاولة مجدداً.`,
      retryable: true,
      isNetwork: true,
    };
  }

  if (lower.includes('failed to fetch') || lower.includes('load failed') || lower.includes('networkerror') || lower.includes('network')) {
    if (isLocallyWeakSignal()) {
      return {
        code: 'NET-WEAK',
        message: `إشارة ${describeLocalLink()} ضعيفة أو متقطعة حالياً ولا تصل للخادم بثبات. يرجى الاقتراب من نقطة التغطية أو التبديل بين الواي فاي وبيانات الهاتف.`,
        retryable: true,
        isNetwork: true,
      };
    }
    return {
      code: 'NET-FETCH',
      message: `تعذر وصول الطلب عبر ${describeLocalLink()} بسبب تقطع لحظي في خط الإنترنت. يرجى إعادة المحاولة.`,
      retryable: true,
      isNetwork: true,
    };
  }

  return {
    code: stage === 'profile' ? 'AUTH-P-ERR' : 'AUTH-S-ERR',
    message: msg || 'تعذر إتمام تسجيل الدخول حالياً. يرجى المحاولة مرة أخرى.',
    retryable: false,
    isNetwork: false,
  };
}

/**
 * Distinguishes local internet drop (ISP/Wi-Fi/GSM) from API/WAF gateway drop
 * by probing a lightweight static origin resource.
 */
export async function refineNetworkClassification(base: ClassifiedAuthError): Promise<ClassifiedAuthError> {
  if (!base.isNetwork || base.code === 'NET-OFFLINE' || base.code.startsWith('HTTP-')) return base;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch('/manifest.webmanifest', {
      method: 'HEAD',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (res.ok) {
      return {
        ...base,
        code: base.code === 'WAF-HTML' ? 'WAF-HTML' : 'API-GW-DROP',
        message: base.code === 'WAF-HTML'
          ? base.message
          : 'الإنترنت يعمل على جهازك، لكن بوابة خدمة الدخول (API/WAF) لم تستجب للطلب مؤقتاً. يرجى المحاولة بعد لحظات.',
      };
    }
  } catch {
    return {
      ...base,
      code: isLocallyWeakSignal() ? 'NET-WEAK' : 'NET-ISP-DROP',
      message: `انقطاع أو تذبذب في ${describeLocalLink()} يمنع وصول الاتصال إلى بوابة الخادم. تحقق من قوة الإشارة أو بدّل بين الواي فاي وبيانات الهاتف.`,
    };
  } finally {
    window.clearTimeout(timer);
  }
  return base;
}

export function formatDiagnosticError(info: ClassifiedAuthError): string {
  return `${info.message} [${info.code}]`;
}

export async function runWithTransientRetry<T>(
  operation: () => Promise<T>,
  classifyFailure: (result: T | null, thrown: unknown) => ClassifiedAuthError | null,
  onRetryStatus?: (statusText: string) => void,
  delaysMs: number[] = [750, 1600]
): Promise<{ result: T | null; error: ClassifiedAuthError | null }> {
  let lastError: ClassifiedAuthError | null = null;
  for (let attempt = 0; attempt <= delaysMs.length; attempt++) {
    try {
      const result = await operation();
      const failure = classifyFailure(result, null);
      if (!failure) return { result, error: null };
      lastError = failure;
      if (!failure.retryable || attempt === delaysMs.length) {
        return { result, error: failure };
      }
    } catch (thrown) {
      const failure = classifyFailure(null, thrown);
      lastError = failure;
      if (!failure || !failure.retryable || attempt === delaysMs.length) {
        return { result: null, error: failure };
      }
    }
    onRetryStatus?.(`الشبكة متذبذبة، جارٍ إعادة المحاولة تلقائياً (${attempt + 1}/${delaysMs.length})…`);
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, delaysMs[attempt]);
    });
  }
  return { result: null, error: lastError };
}
