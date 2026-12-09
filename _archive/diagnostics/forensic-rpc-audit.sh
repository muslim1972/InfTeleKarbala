#!/bin/bash
# تدقيق جنائي قراءة فقط — الدفعة 2: فحص تعريفات الدوال المذكورة في C5..C26
docker exec -i supabase-db psql -U postgres -tA <<'SQL'
SELECT '=== FUNC: ' || p.proname || ' (secdef=' || p.prosecdef || ') ===' || E'\n' ||
       pg_get_functiondef(p.oid)
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname IN ('public', 'itpc')
  AND p.proname = ANY (ARRAY[
    'protect_profile_privileged_columns',
    'rpc_sync_user_auth',
    'get_login_profile',
    'kiosk_get_employees',
    'get_available_profiles_by_ids',
    'verify_continuity_letter',
    'authenticate_training_student',
    'approve_continuity_by_finance',
    'update_and_approve_continuity_by_finance',
    'reject_continuity_by_finance',
    'process_service_continuity_hr_issue',
    'get_departments_bypass_rls',
    'get_managed_employees',
    'search_available_profiles',
    'mark_continuity_printed',
    'mark_long_leave_printed',
    'submit_attendance_record_secure',
    'get_active_visitors_by_range',
    'get_admin_stats_v1',
    'create_training_student',
    'get_random_training_questions'
  ])
ORDER BY p.proname;
SQL
