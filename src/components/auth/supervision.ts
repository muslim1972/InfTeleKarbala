// Local timer refreshes the screen. PostgreSQL decides access using its own clock.
export const enrollmentDeadline = Date.parse('2026-12-28T00:00:00+03:00');
type Profile = {
  role?: string; admin_role?: string | null; is_training_supervisor?: boolean;
  has_attendance_access?: boolean; has_kiosk_access?: boolean;
};
export function isSupervisor(profile: Profile) {
  if (profile.role === 'visitor' || profile.role === 'kiosk') return false;
  return Boolean(profile.role === 'admin' || profile.admin_role?.trim() ||
    profile.is_training_supervisor || profile.has_attendance_access || profile.has_kiosk_access);
}
