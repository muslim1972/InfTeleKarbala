import { toast } from 'react-hot-toast';
import { formatArabicErrorMessage } from '../../../utils/errorMessageFormatter';
import type { SnapshotUploadResult } from './snapshotStorage';

const failures = {
  F01: 'لا توجد بصمة وجه مسجّلة. راجع مسؤول البصمة',
  F02: 'تعذّر فتح الكاميرا. أعد فتح شاشة الحضور',
  F03: 'لم يبدأ بث الكاميرا. أعد فتح شاشة الحضور',
  F04: 'تعذّر تجهيز نماذج الوجه. تحقق من الاتصال ثم أعد المحاولة',
  F05: 'تعذّرت معالجة صورة الوجه. أعد فتح شاشة الحضور',
  F06: 'لم يظهر وجه واضح في صورة المراجعة. واجه الكاميرا وحسّن الإضاءة',
  F07: 'تعذّر التقاط صورة صالحة. أعد فتح الكاميرا',
  F08: 'لم يتأكد رفع الصورة. تحقق من الاتصال ثم أعد المحاولة',
  F11: 'مرجع الوجه غير مكتمل. راجع مسؤول البصمة',
  F21: 'اسمح باستخدام الكاميرا في إعدادات الموقع',
  F22: 'لم يعثر الجهاز على كاميرا',
  F23: 'تعذّر تشغيل الكاميرا. أغلق التطبيقات التي تستخدمها',
  F24: 'انتهت مهلة فتح الكاميرا. تحقق من الإذن',
  F25: 'الكاميرا لا تدعم إعدادات التصوير المطلوبة',
  F31: 'لم تظهر نافذة الكاميرا. أعد فتح شاشة الحضور',
  F32: 'انتهت مهلة بدء بث الكاميرا',
  F41: 'انقطع الاتصال أثناء تجهيز التعرف على الوجه',
  F42: 'انتهت مهلة تنزيل نماذج الوجه. تحقق من الاتصال',
  F43: 'تعذّر تحميل مكوّن التعرّف. أعد فتح التطبيق مع اتصال جيد',
  F44: 'لم تكتمل ملفات التعرّف على الوجه. أعد المحاولة',
  F51: 'تجاوز تحليل الوجه مهلة المعالجة على الجهاز',
  F52: 'انتهت مهلة فحص صورة المراجعة',
  F53: 'تعذّر تحليل صورة المراجعة على الجهاز',
  F71: 'لم تصل صورة من الكاميرا. أعد فتح شاشة الحضور',
  F72: 'تعذّر تجهيز مساحة التقاط الصورة على الجهاز',
  F73: 'أبعاد الصورة غير صالحة',
  F74: 'تعذّر ضغط الصورة أو كانت فارغة',
  F81: 'انتهت مهلة رفع الصورة. تحقق من الاتصال',
  F82: 'انقطع الاتصال أثناء رفع الصورة',
  F83: 'انتهت صلاحية جلسة رفع الصورة. سجّل الدخول مجدداً',
  F84: 'رُفض إذن حفظ الصورة. راجع مسؤول البصمة',
  F85: 'خدمة حفظ الصورة غير متاحة. راجع الدعم',
  F86: 'لم يصل تأكيد مرجع الصورة من التخزين',
  F87: 'خدمة رفع الصور مشغولة حالياً. أعد المحاولة بعد قليل',
  F88: 'انتهت مهلة رفع صورة المراجعة',
  F89: 'تعذّر رفع صورة المراجعة',
  F90: 'تجاوز حجم الصورة الحد المسموح',
  F91: 'رفض التخزين صيغة الصورة',
};
export type PunchFailure = keyof typeof failures;
export function reportPunchFailure(code: PunchFailure) {
  toast.error(`لم تُسجّل البصمة (${code} · ${__APP_VERSION__}). ${failures[code]}. إذا تكرر الخطأ صوّر الرسالة وتوجّه إلى الطرفية.`, { duration: 9000 });
}
export function classifyFailure(stage: PunchFailure, error: unknown): PunchFailure {
  const message = error instanceof Error ? error.message : String(error);
  if (stage === 'F02' && error instanceof Error) {
    const names: Record<string, PunchFailure> = { NotAllowedError: 'F21', NotFoundError: 'F22',
      NotReadableError: 'F23', CameraTimeout: 'F24', OverconstrainedError: 'F25' };
    return names[error.name] ?? stage;
  }
  if (stage === 'F04' && !navigator.onLine) return 'F41';
  if (message === 'Face models timed out') return 'F42';
  if (/imported module|module script|chunk/i.test(message)) return 'F43';
  if (/Incomplete face models|weights|tensor shape/i.test(message)) return 'F44';
  if (message === 'Camera view unavailable') return 'F31';
  if (message === 'Video playback timeout') return 'F32';
  if (message === 'Face inference timeout') return 'F51';
  if (message === 'Review detection timeout') return 'F52';
  if (/Video not active|إطار فارغ/.test(message)) return 'F71';
  if (/canvas/i.test(message)) return 'F72';
  if (message.includes('أبعاد الإطار')) return 'F73';
  if (message.includes('الصورة الملتقطة فارغة')) return 'F74';
  if (message === 'Upload timeout') return 'F81';
  if (message === 'Review upload timeout') return 'F88';
  return stage;
}
export function uploadFailure(result: SnapshotUploadResult, review = false): PunchFailure {
  if (!navigator.onLine || /failed to fetch|network|load failed/i.test(result.error ?? '')) return 'F82';
  if (result.status === 401 || /jwt|unauthorized/i.test(result.error ?? '')) return 'F83';
  if (result.status === 403 || /permission denied|row.level security/i.test(result.error ?? '')) return 'F84';
  if (result.status === 413) return 'F90';
  if (result.status === 415) return 'F91';
  if (result.status === 429) return 'F87';
  if (result.status === 404 || (result.status ?? 0) >= 500) return 'F85';
  if (result.error?.includes('رابط الصورة')) return 'F86';
  if (/بيانات صورة|صيغة الصورة|بيانات الصورة|محتوى الصورة/.test(result.error ?? '')) return 'F74';
  return review ? 'F89' : 'F08';
}
export function submissionFailure(error: unknown) {
  const message = formatArabicErrorMessage(error, 'تعذّر تأكيد البصمة. تحقق من السجل قبل التكرار');
  const code = message.includes('لم يظهر وجه') ? 'S01'
    : message.includes('فحص الصورة') ? 'S02'
    : message.includes('إثبات حضورك باستخدام') ? 'S03'
    : message.includes('معرّف الجهاز') ? 'S04'
    : message.includes('تأكيد تسجيل') ? 'S05'
    : message.includes('مهلة الأمان') ? 'S06'
    : message.includes('غير معتمد') ? 'S07'
    : message.includes('الاتصال') || message.includes('الإنترنت') ? 'S08' : 'S09';
  return `(${code} · ${__APP_VERSION__}) ${message}`;
}
