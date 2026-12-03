-- 1. فحص سجل تشغيل cron لمهمة evaluate_morning_shift_daily
SELECT j.jobname, d.start_time AT TIME ZONE 'Asia/Baghdad' AS baghdad_start, d.status, d.return_message
FROM cron.job_run_details d
JOIN cron.job j ON j.jobid = d.jobid
WHERE j.jobname = 'evaluate_morning_shift_daily'
ORDER BY d.start_time DESC
LIMIT 10;

-- 2. فحص حساب الكيوسك في auth.users و profiles
SELECT id, email, encrypted_password IS NOT NULL AS has_pw, banned_until, deleted_at
FROM auth.users
WHERE email LIKE '%kiosk%' OR id = '25971357-feec-4e7d-80c8-97f708072310';

-- 3. فحص دالة kiosk_device_check
SELECT pg_get_functiondef(oid) FROM pg_proc WHERE proname = 'kiosk_device_check';

-- 4. فحص تواريخ تحديث سجل سوسن كرباك وشعبة الموارد البشرية
SELECT 'sawsan_profile' AS src, updated_at AT TIME ZONE 'Asia/Baghdad' AS updated_baghdad FROM public.profiles WHERE id = '616b3c60-9f8f-4e36-853c-b912aa60ce71'
UNION ALL
SELECT 'hr_dept', updated_at AT TIME ZONE 'Asia/Baghdad' FROM public.departments WHERE id = '8669731c-bca9-46c5-9def-710e71c6f267'
UNION ALL
SELECT 'aseel_profile', updated_at AT TIME ZONE 'Asia/Baghdad' FROM public.profiles WHERE id = '8e167547-3ea1-42a8-a6a4-2f3fc15b017a';
