SELECT tgname, pg_get_triggerdef(oid)
FROM pg_trigger
WHERE tgrelid = 'public.attendance_records'::regclass AND NOT tgisinternal;
