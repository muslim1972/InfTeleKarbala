-- SEC-02: إغلاق تصعيد الصلاحيات في جدول profiles وتنظيف السياسات الـ 13 المتضاربة

-- 1. تحصين دوال التحقق المساعدة بـ search_path آمن
ALTER FUNCTION public.is_admin() SET search_path = public, pg_temp;
ALTER FUNCTION public.is_privileged_user() SET search_path = public, pg_temp;
ALTER FUNCTION public.get_my_admin_role() SET search_path = public, pg_temp;
ALTER FUNCTION public.get_my_governorate() SET search_path = public, pg_temp;
ALTER FUNCTION public.is_kiosk_user() SET search_path = public, pg_temp;

-- 2. سحب كافة الصلاحيات من المجهول (anon) والصلاحيات الخطرة من authenticated
REVOKE ALL ON public.profiles FROM anon;
REVOKE ALL ON public.profiles FROM PUBLIC;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.profiles FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles TO authenticated;
GRANT ALL ON public.profiles TO service_role;

-- 3. تنظيف جميع السياسات الـ 13 القديمة والمتداخلة على public.profiles
DROP POLICY IF EXISTS "Profiles update access" ON public.profiles;
DROP POLICY IF EXISTS "Admins can update all profiles" ON public.profiles;
DROP POLICY IF EXISTS "Strict profiles select" ON public.profiles;
DROP POLICY IF EXISTS "Strict role-based access" ON public.profiles;
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
DROP POLICY IF EXISTS "profiles_delete_policy" ON public.profiles;
DROP POLICY IF EXISTS "profiles_insert_policy" ON public.profiles;
DROP POLICY IF EXISTS "profiles_select_policy" ON public.profiles;
DROP POLICY IF EXISTS "profiles_update_policy" ON public.profiles;
DROP POLICY IF EXISTS "kiosk_read_profiles" ON public.profiles;
DROP POLICY IF EXISTS "Profiles read access" ON public.profiles;
DROP POLICY IF EXISTS "Profiles insert access" ON public.profiles;
DROP POLICY IF EXISTS "Profiles delete access" ON public.profiles;

-- 4. إنشاء 4 سياسات نظيفة وصارمة فقط (TO authenticated حصراً)
CREATE POLICY "sec02_profiles_select"
ON public.profiles
FOR SELECT
TO authenticated
USING (
    id = auth.uid()
    OR get_my_admin_role() IN ('developer', 'general')
    OR (
        get_my_admin_role() IN ('it_supervisor', 'hr', 'finance', 'media', 'biometric', 'hr_supervisor', 'attendance_supervisor')
        AND governorate = get_my_governorate()
    )
    OR is_kiosk_user()
);

CREATE POLICY "sec02_profiles_insert_admin_only"
ON public.profiles
FOR INSERT
TO authenticated
WITH CHECK (
    get_my_admin_role() IN ('developer', 'general')
    OR (
        get_my_admin_role() IN ('it_supervisor', 'hr')
        AND governorate = get_my_governorate()
    )
);

CREATE POLICY "sec02_profiles_update_strict"
ON public.profiles
FOR UPDATE
TO authenticated
USING (
    id = auth.uid()
    OR get_my_admin_role() IN ('developer', 'general', 'biometric', 'hr_supervisor')
    OR (
        get_my_admin_role() IN ('it_supervisor', 'hr', 'attendance_supervisor')
        AND governorate = get_my_governorate()
    )
)
WITH CHECK (
    id = auth.uid()
    OR get_my_admin_role() IN ('developer', 'general', 'biometric', 'hr_supervisor')
    OR (
        get_my_admin_role() IN ('it_supervisor', 'hr', 'attendance_supervisor')
        AND governorate = get_my_governorate()
    )
);

CREATE POLICY "sec02_profiles_delete_admin_only"
ON public.profiles
FOR DELETE
TO authenticated
USING (
    get_my_admin_role() IN ('developer', 'general')
    OR (
        get_my_admin_role() IN ('it_supervisor', 'hr')
        AND governorate = get_my_governorate()
    )
);

-- 5. Trigger حراسة الأعمدة المحمية (منع تصعيد الصلاحيات وتغيير الأدوار من غير المخولين)
CREATE OR REPLACE FUNCTION public.protect_profile_privileged_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_actor_id UUID := auth.uid();
    v_actor_role TEXT;
    v_actor_gov TEXT;
    v_jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', true), '');
BEGIN
    -- السماح الكامل للعمليات الداخلية للنظام أو service_role
    IF v_actor_id IS NULL OR v_jwt_role = 'service_role' THEN
        RETURN NEW;
    END IF;

    SELECT
        CASE WHEN admin_role = 'it_supervisor' THEN 'developer' ELSE admin_role END,
        governorate
    INTO v_actor_role, v_actor_gov
    FROM public.profiles
    WHERE id = v_actor_id;

    -- في حالة INSERT من مستخدم مصادق عليه
    IF TG_OP = 'INSERT' THEN
        IF v_actor_role NOT IN ('developer', 'general', 'hr') THEN
            RAISE EXCEPTION 'Unauthorized profile creation' USING ERRCODE = '42501';
        END IF;
        IF v_actor_role NOT IN ('developer', 'general') AND (NEW.role = 'admin' OR NEW.admin_role IN ('developer', 'general')) THEN
            RAISE EXCEPTION 'Unauthorized assignment of top administrative role' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
    END IF;

    -- في حالة UPDATE: منع المستخدم غير الإداري من تعديل أي عمود محمي في صفه
    IF v_actor_role IS NULL OR v_actor_role NOT IN ('developer', 'general', 'hr', 'biometric', 'hr_supervisor', 'attendance_supervisor') THEN
        IF (
            NEW.role IS DISTINCT FROM OLD.role
            OR NEW.admin_role IS DISTINCT FROM OLD.admin_role
            OR NEW.supervisor_level IS DISTINCT FROM OLD.supervisor_level
            OR NEW.governorate IS DISTINCT FROM OLD.governorate
            OR NEW.has_attendance_access IS DISTINCT FROM OLD.has_attendance_access
            OR NEW.has_kiosk_access IS DISTINCT FROM OLD.has_kiosk_access
            OR NEW.has_printer_access IS DISTINCT FROM OLD.has_printer_access
            OR NEW.is_printer_operator IS DISTINCT FROM OLD.is_printer_operator
            OR NEW.has_capacities_access IS DISTINCT FROM OLD.has_capacities_access
            OR NEW.can_access_promotion IS DISTINCT FROM OLD.can_access_promotion
            OR NEW.can_view_requests IS DISTINCT FROM OLD.can_view_requests
            OR NEW.is_promotion_lecturer IS DISTINCT FROM OLD.is_promotion_lecturer
            OR NEW.is_training_supervisor IS DISTINCT FROM OLD.is_training_supervisor
            OR NEW.job_number IS DISTINCT FROM OLD.job_number
            OR NEW.username IS DISTINCT FROM OLD.username
            OR NEW.email IS DISTINCT FROM OLD.email
            OR NEW.password IS DISTINCT FROM OLD.password
            OR NEW.password_hash IS DISTINCT FROM OLD.password_hash
            OR NEW.department_id IS DISTINCT FROM OLD.department_id
            OR NEW.work_schedule_id IS DISTINCT FROM OLD.work_schedule_id
            OR NEW.is_retired IS DISTINCT FROM OLD.is_retired
            OR (NEW.primary_device_id IS DISTINCT FROM OLD.primary_device_id AND OLD.primary_device_id IS NOT NULL)
        ) THEN
            RAISE EXCEPTION 'Unauthorized modification of protected profile fields' USING ERRCODE = '42501';
        END IF;
    ELSIF v_actor_role NOT IN ('developer', 'general') THEN
        -- المسؤول الفرعي (hr / biometric / ...) لا يستطيع ترقية نفسه أو غيره إلى developer أو general
        IF (
            (NEW.admin_role IS DISTINCT FROM OLD.admin_role AND NEW.admin_role IN ('developer', 'general'))
            OR (NEW.role IS DISTINCT FROM OLD.role AND NEW.role = 'admin' AND v_actor_role <> 'hr')
            OR (NEW.governorate IS DISTINCT FROM OLD.governorate)
        ) THEN
            RAISE EXCEPTION 'Unauthorized privilege escalation' USING ERRCODE = '42501';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sec02_protect_profile_columns ON public.profiles;
CREATE TRIGGER trg_sec02_protect_profile_columns
BEFORE INSERT OR UPDATE ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.protect_profile_privileged_columns();
