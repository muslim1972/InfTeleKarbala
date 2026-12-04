-- 1. عرض جميع نسخ modify_leave_request
SELECT p.oid, pg_get_function_identity_arguments(p.oid) AS args, pg_get_functiondef(p.oid) AS def
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'modify_leave_request';

-- 2. فحص استباقي لأي دوال أخرى مكررة الاسم (Overloaded) في public
SELECT p.proname, count(*) AS cnt, array_agg(pg_get_function_identity_arguments(p.oid)) AS signatures
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
GROUP BY p.proname
HAVING count(*) > 1
ORDER BY p.proname;
