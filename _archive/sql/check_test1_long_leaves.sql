SELECT id, leave_type, status, leave_status, cancellation_status, days_count, start_date, end_date, hr_cut_status, is_deducted, created_at
FROM leave_requests
WHERE user_id = '4b16b87b-04ba-4bc7-8958-462f74b8c073'
  AND leave_type = 'long_regular'
ORDER BY created_at DESC;

SELECT id, movement_type, status, effective_date, linked_leave_id, created_at
FROM hr_movement_requests
WHERE user_id = '4b16b87b-04ba-4bc7-8958-462f74b8c073'
ORDER BY created_at DESC;
