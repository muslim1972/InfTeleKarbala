SELECT p.proname, p.oid, pg_get_function_identity_arguments(p.oid) AS args, pg_get_functiondef(p.oid) AS def
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('submit_leave_request', 'set_promotion_permission', 'authenticate_training_student')
ORDER BY p.proname, p.oid;
