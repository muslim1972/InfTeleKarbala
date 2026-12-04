SELECT p.proname, pg_get_functiondef(p.oid)
FROM pg_proc p
JOIN pg_namespace n ON p.pronamespace = n.oid
WHERE n.nspname = 'public'
  AND p.proname IN (
    'respond_to_substitute_request',
    'submit_hr_movement_request',
    'process_hr_movement_finance',
    'mark_hr_movement_printed'
  );
