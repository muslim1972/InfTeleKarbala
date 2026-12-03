-- 1. فحص دالة kiosk_get_authorized_supervisors وصلاحياتها
SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args, p.proacl
FROM pg_proc p
JOIN pg_namespace n ON p.pronamespace = n.oid
WHERE n.nspname = 'public' AND p.proname LIKE 'kiosk%';

-- 2. فحص جهاز الكيوسك KSK-D6BC994EDF
SELECT id, name, activation_code, is_active, expires_at, created_at
FROM public.kiosk_devices
WHERE activation_code = 'KSK-D6BC994EDF';

-- 3. فحص بيانات سوسن كرباك ورائد سعد وأقسامهما
SELECT id, full_name, job_number, department_id, supervisor_id, role, admin_role
FROM public.profiles
WHERE job_number = '103129666' OR full_name LIKE '%رائد سعد%' OR full_name LIKE '%سوسن%';

-- 4. فحص الأقسام المرتبطة
SELECT id, name, parent_id, level, manager_id, deputy_manager_id
FROM public.departments
WHERE name LIKE '%الموارد البشرية%' OR name LIKE '%التراسل%' OR id IN (
    SELECT department_id FROM public.profiles WHERE job_number = '103129666'
);

-- 5. فحص آخر إشعارات تخص سوسن كرباك
SELECT sn.id, sn.recipient_id, p_rec.full_name AS recipient_name, sn.type, sn.title, sn.content, sn.created_at
FROM public.system_notifications sn
LEFT JOIN public.profiles p_rec ON p_rec.id = sn.recipient_id
WHERE sn.content LIKE '%سوسن%' OR sn.sender_id IN (SELECT id FROM public.profiles WHERE job_number = '103129666')
ORDER BY sn.created_at DESC
LIMIT 10;
