import { supabase } from '../../../lib/supabase';

export interface SnapshotUploadResult {
  url: string | null;
  status?: number;
  /** سبب فشل الرفع بالتفصيل — يُستخدم في ملاحظات البصمة للتشخيص */
  error?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * رفع لقطة الكاميرا إلى حاوية attendance-snapshots على تخزين خادم الوزارة
 * (same-origin عبر khr-itpc.egov.iq/storage/v1) — تخزين محلي فقط بلا أي مسار خارجي:
 * بيئة الوزارة مقفلة خارجياً ولا يمكن اعتماد ممرات اتصال خارجية (حتى onesignal
 * معطلة بانتظار ممر أمني) — أي اعتماد على R2/Vercel غير موثوق رفعاً وعرضاً.
 * يعيد { url } عند النجاح أو { url: null, error } مع سبب مفصّل — لا يرمي استثناءات.
 */
export const uploadSnapshot = async (base64Data: string, prefix: string = 'snapshot'): Promise<SnapshotUploadResult> => {
  try {
    if (!base64Data) return { url: null, error: 'لا توجد بيانات صورة' };

    // تحليل صارم لصيغة data URL — اللوحات الفارغة ("data:,") تُرفض فوراً
    const match = /^data:(image\/[a-z+]+);base64,(.+)$/i.exec(base64Data);
    if (!match) return { url: null, error: 'صيغة الصورة غير صالحة' };
    if (match[2].length < 64) return { url: null, error: 'بيانات الصورة فارغة' };

    const contentType = match[1].toLowerCase();
    const raw = window.atob(match[2]);
    if (raw.length < 32) return { url: null, error: 'محتوى الصورة فارغ' };

    const uInt8Array = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; ++i) uInt8Array[i] = raw.charCodeAt(i);

    // تحديد الامتداد المناسب
    let ext = 'webp';
    if (contentType.includes('jpeg') || contentType.includes('jpg')) ext = 'jpg';
    else if (contentType.includes('png')) ext = 'png';

    // أرقام فقط: أي رمز بين قوسين مربعين يحوي نقطتين (صنف اعتباطي) يولّد قاعدة
    // CSS تالفة لدى ماسح Tailwind (تحذير esbuild css minify) — لذا نتجنبها هنا
    const timestamp = new Date().toISOString().replace(/[^0-9]/g, '');
    const randomStr = Math.random().toString(36).substring(2, 8);
    const fileName = `${prefix}_${timestamp}_${randomStr}.${ext}`;

    // اختيار العميل المصادق عليه (في وضع الكيوسك أو جلسة الموظف العادية)
    let client = supabase;
    if (prefix === 'kiosk') {
      try {
        const { kioskSupabase } = await import('../../kiosk/kioskService');
        const { data: sess } = await kioskSupabase.auth.getSession();
        if (sess?.session) {
          client = kioskSupabase as any;
        }
      } catch { /* fallback to default supabase client */ }
    }

    // 3 محاولات تلقائية قبل تثبيت البصمة (إعادة المحاولة اليدوية تحسب بصمة جديدة)
    // نمرر ArrayBuffer مباشرة لتفادي تحويل Blob إلى FormData في supabase-js (الذي يُرفض بخطأ 500)
    const MAX_ATTEMPTS = 3;
    let lastError: unknown = 'سبب غير معروف';
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const { data, error } = await client.storage
        .from('attendance-snapshots')
        .upload(fileName, uInt8Array.buffer, { contentType, upsert: false });

      if (!error) {
        const { data: publicUrlData } = client.storage
          .from('attendance-snapshots')
          .getPublicUrl(data?.path || fileName);
        const publicUrl = publicUrlData?.publicUrl || null;
        return publicUrl
          ? { url: publicUrl }
          : { url: null, error: 'تعذر تركيب رابط الصورة العام' };
      }

      lastError = error;
      console.error(`Snapshot upload attempt ${attempt}/${MAX_ATTEMPTS} failed:`, error);
      // خطأ الصلاحيات أو الحاوية لا يتغير بالمحاولة — نكسر فوراً لتوفير الوقت
      const msg = String((error as any)?.message || error || '');
      if (/row.level security|permission denied/i.test(msg)) break;
      if (/\b(401|403|404|unauthorized|invalid|jws|jwt|bucket|not found)\b/i.test(msg)) break;
      if (attempt < MAX_ATTEMPTS) await sleep(250 * attempt);
    }
    return { url: null, status: Number((lastError as any)?.statusCode ?? (lastError as any)?.status),
      error: String((lastError as any)?.message || lastError).slice(0, 140) };
  } catch (error: any) {
    console.error('Snapshot upload exception:', error);
    return { url: null, error: String(error?.message || error).slice(0, 140) };
  }
};
