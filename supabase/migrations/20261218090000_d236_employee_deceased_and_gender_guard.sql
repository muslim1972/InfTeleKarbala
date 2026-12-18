BEGIN;
SET LOCAL lock_timeout = '4s';

-- D236: Employee deceased status + female-only guard for childbirth/maternity leaves
CREATE OR REPLACE FUNCTION public.is_employee_detached(
  p_status text,
  p_detachment_date date,
  p_check_date date DEFAULT ((now() AT TIME ZONE 'Asia/Baghdad'::text))::date
)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN p_status IN ('secondment', 'five_year_leave', 'caregiver_leave') THEN
      p_detachment_date IS NULL OR p_check_date >= p_detachment_date
    WHEN p_status = 'deceased' THEN
      p_detachment_date IS NOT NULL AND p_check_date >= p_detachment_date
    ELSE false
  END
$$;
REVOKE ALL ON FUNCTION public.is_employee_detached(text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_employee_detached(text, date, date) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_attendance_exempt(s text, detached date, day_to_check date)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN s IN ('childbirth_leave', 'maternity_leave', 'deceased') THEN
      detached IS NOT NULL AND day_to_check >= detached
    ELSE public.is_employee_detached(s, detached, day_to_check)
  END
$$;
REVOKE ALL ON FUNCTION public.is_attendance_exempt(text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_attendance_exempt(text, date, date) TO authenticated, service_role;

-- Update profiles constraint:
-- 1) childbirth_leave & maternity_leave require female gender + detachment date
-- 2) deceased requires detachment date (death date)
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_administrative_status_check;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_administrative_status_check CHECK (
    administrative_status IS NULL
    OR administrative_status IN ('secondment', 'five_year_leave', 'caregiver_leave')
    OR (
      administrative_status IN ('childbirth_leave', 'maternity_leave')
      AND admin_status_detachment_date IS NOT NULL
      AND gender = 'female'
    )
    OR (
      administrative_status = 'deceased'
      AND admin_status_detachment_date IS NOT NULL
    )
  );

-- Defense in depth: block deceased employees from submitting leave or continuity requests at DB level
CREATE OR REPLACE FUNCTION public.prevent_deceased_interactive_writes()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_status text;
BEGIN
  SELECT administrative_status INTO v_status
  FROM public.profiles
  WHERE id = NEW.user_id;

  IF v_status = 'deceased' THEN
    RAISE EXCEPTION 'انتقل الموظف إلى رحمة الله تعالى ولا يمكن إجراء طلبات تفاعلية على هذا الحساب'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.prevent_deceased_interactive_writes() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_prevent_deceased_leave_requests ON public.leave_requests;
CREATE TRIGGER trg_prevent_deceased_leave_requests
  BEFORE INSERT ON public.leave_requests
  FOR EACH ROW EXECUTE FUNCTION public.prevent_deceased_interactive_writes();

DROP TRIGGER IF EXISTS trg_prevent_deceased_continuity_requests ON public.service_continuity_requests;
CREATE TRIGGER trg_prevent_deceased_continuity_requests
  BEFORE INSERT ON public.service_continuity_requests
  FOR EACH ROW EXECUTE FUNCTION public.prevent_deceased_interactive_writes();

NOTIFY pgrst, 'reload schema';
COMMIT;
