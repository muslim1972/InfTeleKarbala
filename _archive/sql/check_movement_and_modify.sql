SELECT column_name, is_nullable, data_type
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'hr_movement_requests'
  AND column_name IN ('leave_order_number', 'leave_order_date', 'attachment_url');

SELECT pg_get_functiondef(oid)
FROM pg_proc
WHERE proname IN ('submit_hr_movement_request', 'modify_leave_request');
