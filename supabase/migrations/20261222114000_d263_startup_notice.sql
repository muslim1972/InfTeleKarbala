-- D263. Initial Karbala edition only. Never overwrite a later publication or pause.
INSERT INTO public.media_content (type, governorate, is_active, title, content)
SELECT 'startup_notice', 'karbala', true, 'تنويه بشأن تحديث تطبيق المديرية',
$notice$يتحقق التطبيق من التحديثات وينزّلها تلقائياً عند توفر اتصال بالإنترنت.
إذا ظهرت رسالة نجاح التحديث، تابع استخدام التطبيق كالمعتاد.
إذا طُلب منك إعادة التشغيل، احفظ عملك واضغط «إعادة التشغيل الآن»، أو أغلق التطبيق بالكامل وافتحه مجدداً مع اتصال جيد بالإنترنت.
إذا تعذّر تثبيت البصمة، صوّر رسالة الخطأ مع الرمز ورقم الإصدار، وتوجّه مباشرة إلى جهاز البصمة الطرفي لإثبات حضورك وحفظ حقك.$notice$
WHERE NOT EXISTS (
  SELECT 1 FROM public.media_content WHERE type = 'startup_notice' AND governorate = 'karbala'
);
