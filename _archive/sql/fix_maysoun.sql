SELECT id, username, full_name, admin_role, has_attendance_access FROM profiles WHERE admin_role = 'media' OR full_name LIKE '%ميسون%';
UPDATE profiles SET has_attendance_access = false WHERE admin_role = 'media' OR full_name LIKE '%ميسون%';
SELECT id, username, full_name, admin_role, has_attendance_access FROM profiles WHERE admin_role = 'media' OR full_name LIKE '%ميسون%';
