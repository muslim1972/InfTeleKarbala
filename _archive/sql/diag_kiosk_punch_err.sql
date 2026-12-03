SELECT p.proname, pg_get_functiondef(p.oid)
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND (
    p.proname IN ('submit_attendance_record_secure', 'kiosk_activate', 'kiosk_device_check', 'admin_set_kiosk_password')
    OR p.prosrc ILIKE '%لا يمكنك تعديل أو تسجيل حضور لموظف آخر%'
  );
