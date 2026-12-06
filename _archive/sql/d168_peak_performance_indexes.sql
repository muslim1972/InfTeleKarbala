-- =====================================================================
-- D168: فهارس الأداء العالي لذروة 2,000 مستخدم متزامن (07:30 - 08:45)
-- آمنة 100% (IF NOT EXISTS) — تلغي عمليات Sequential Scan على الجداول الحارة
-- =====================================================================

-- 1. جدول البصمات: فحص سجل اليوم والتحقق السريع للموظف وتقارير الشهر
CREATE INDEX IF NOT EXISTS idx_attendance_records_emp_created_desc
  ON public.attendance_records (employee_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_attendance_records_emp_checkin_desc
  ON public.attendance_records (employee_id, check_in DESC);

-- 2. جدول الطلبات والإجازات: استعلامات إشعارات الموظف والمسؤول وفحص إجازات اليوم
CREATE INDEX IF NOT EXISTS idx_leave_requests_user_unread
  ON public.leave_requests (user_id, is_read_by_employee)
  WHERE is_read_by_employee = false;

CREATE INDEX IF NOT EXISTS idx_leave_requests_supervisor_pending
  ON public.leave_requests (supervisor_id, status);

CREATE INDEX IF NOT EXISTS idx_leave_requests_user_dates_approved
  ON public.leave_requests (user_id, start_date, end_date)
  WHERE status = 'approved';

-- 3. جدول الإشعارات النظامية: جلب غير المقروءة فور الدخول
CREATE INDEX IF NOT EXISTS idx_system_notifications_recipient_unread
  ON public.system_notifications (recipient_id, is_read, created_at DESC)
  WHERE is_read = false;

-- 4. جدول ربط مواقع العمل: تسريع فحص النطاق الجغرافي (Geofence)
CREATE INDEX IF NOT EXISTS idx_work_location_employees_emp
  ON public.work_location_employees (employee_id);

-- 5. جدول طلبات تغيير الأجهزة: تسريع فحص الجهاز المعتمد عند التبصيم
CREATE INDEX IF NOT EXISTS idx_device_change_requests_emp_status
  ON public.device_change_requests (employee_id, status, created_at DESC);

-- 6. تحديث إحصائيات المخطط (Query Planner) فوراً
ANALYZE public.attendance_records;
ANALYZE public.leave_requests;
ANALYZE public.system_notifications;
ANALYZE public.work_location_employees;
ANALYZE public.device_change_requests;
ANALYZE public.profiles;
