-- 1. جميع موظفي شعبة ادارة الموارد البشرية
SELECT id, full_name, job_number, work_schedule_id, is_kiosk_exempt
FROM public.profiles
WHERE department_id = '8669731c-bca9-46c5-9def-710e71c6f267'
ORDER BY full_name;

-- 2. جميع إشعارات البصمة والتأخير والغياب الخاصة بموظفي الموارد البشرية (آخر 14 يوم)
SELECT sn.created_at AT TIME ZONE 'Asia/Baghdad' AS baghdad_time,
       p_rec.full_name AS recipient_name,
       sn.type, sn.title, sn.content
FROM public.system_notifications sn
LEFT JOIN public.profiles p_rec ON p_rec.id = sn.recipient_id
WHERE sn.type LIKE 'attendance%'
  AND sn.created_at >= NOW() - INTERVAL '14 days'
  AND (
    sn.metadata->>'employee_id' IN (SELECT id::text FROM public.profiles WHERE department_id = '8669731c-bca9-46c5-9def-710e71c6f267')
    OR sn.content ILIKE ANY (SELECT '%' || split_part(full_name, ' ', 1) || ' ' || split_part(full_name, ' ', 2) || '%' FROM public.profiles WHERE department_id = '8669731c-bca9-46c5-9def-710e71c6f267')
  )
ORDER BY sn.created_at DESC
LIMIT 40;

-- 3. فحص دالة kiosk_activate و kiosk_get_employees
SELECT pg_get_functiondef(oid) FROM pg_proc WHERE proname IN ('kiosk_activate', 'kiosk_get_employees');
