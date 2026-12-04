SELECT id, full_name, username, role, admin_role, has_attendance_access
FROM profiles
WHERE full_name LIKE '%تجريبي 1%' OR username LIKE '%test%';

SELECT p.proname
FROM pg_proc p
JOIN pg_namespace n ON p.pronamespace = n.oid
WHERE n.nspname = 'public'
  AND (pg_get_functiondef(p.oid) ILIKE '%معتمد من البديل%' OR pg_get_functiondef(p.oid) ILIKE '%إجازة اعتيادية طويلة%');
