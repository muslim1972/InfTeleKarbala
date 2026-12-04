-- D159: تنظيف الدوال المكررة (Overloaded Functions) في public لمنع تعارض PostgREST وأي التفاف أمني

-- 1. authenticate_training_student: إبقاء النسخة المحصنة بالمحافظة (3 معاملات) وإسقاط القديمة (معاملين)
DROP FUNCTION IF EXISTS public.authenticate_training_student(text, text);

-- 2. set_promotion_permission: إبقاء النسخة الموحدة (5 معاملات مع DEFAULT NULL) وإسقاط الوسيطة (3 معاملات)
DROP FUNCTION IF EXISTS public.set_promotion_permission(uuid, boolean, boolean);

-- 3. submit_leave_request: إسقاط النسختين القديمتين والإبقاء على نسخة واحدة فقط
DROP FUNCTION IF EXISTS public.submit_leave_request(date, date, integer, text);
DROP FUNCTION IF EXISTS public.submit_leave_request(uuid, uuid, date, date, integer, text, text, uuid[]);

-- التحقق النهائي: يجب أن يعيد 0 صفوف
SELECT p.proname, count(*) AS cnt
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
GROUP BY p.proname
HAVING count(*) > 1;
