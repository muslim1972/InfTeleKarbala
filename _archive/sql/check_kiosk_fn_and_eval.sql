SELECT pg_get_functiondef(oid) FROM pg_proc WHERE proname = 'kiosk_get_authorized_supervisors';
SELECT pg_get_functiondef(oid) FROM pg_proc WHERE proname = 'evaluate_morning_shift_daily_attendance';
