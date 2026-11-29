-- ==============================================================================
-- حصر استعراض لقطات البصمة حصراً بمن تظهر له تبويبة «إعداد البصمة»
-- وحجب الكيوسك حظراً مطلقاً من قراءة الصور (إسقاط أعمى فقط)
-- وحجب أي مشرف عام رُفعت منه صلاحية إعداد البصمة (has_attendance_access = false)
-- ==============================================================================

-- 1. دالة أمان مركزية لتحديد صلاحية الوصول لتبويبة إعداد البصمة وقراءة لقطاتها
CREATE OR REPLACE FUNCTION public.can_access_attendance_settings(p_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    v_profile record;
BEGIN
    IF p_user_id IS NULL THEN
        RETURN false;
    END IF;

    -- أجهزة الكيوسك محظورة كلياً من استعراض أو قراءة الصور (إسقاط أعمى فقط لحظة البصمة)
    IF public.is_kiosk_user() THEN
        RETURN false;
    END IF;

    SELECT id, role, admin_role, has_attendance_access, username
    INTO v_profile
    FROM public.profiles
    WHERE id = p_user_id;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    -- المطور ومسؤولو البصمة المباشرون
    IF v_profile.admin_role = 'developer' THEN
        RETURN true;
    END IF;

    IF v_profile.admin_role IN ('biometric', 'attendance_supervisor') OR v_profile.username = 'attend' THEN
        RETURN true;
    END IF;

    -- المشرف العام أو أي مستخدم آخر: يشترط صراحةً وجود صلاحية إعداد البصمة (has_attendance_access = true)
    -- فإذا حُجب إعداد البصمة عن المشرف العام (has_attendance_access = false أو null) يُحجب استعراض الصور فوراً
    IF v_profile.has_attendance_access IS TRUE THEN
        RETURN true;
    END IF;

    RETURN false;
END;
$$;

-- منح إذن تنفيذ الدالة للمستخدمين المصادق عليهم
GRANT EXECUTE ON FUNCTION public.can_access_attendance_settings(uuid) TO authenticated;

-- 2. تحديث سياسة SELECT على جدول storage.objects لحاوية attendance-snapshots
DROP POLICY IF EXISTS sec03_objects_select_authenticated ON storage.objects;
CREATE POLICY sec03_objects_select_authenticated ON storage.objects
    FOR SELECT TO authenticated
    USING (
        bucket_id IN ('avatar-images', 'order-image', 'Lectures', 'knowledge', 'quran', 'chat-files', 'image-message', 'voice-messages')
        OR (
            bucket_id = 'leave-order-attachments'
            AND (
                (storage.foldername(name))[1] = auth.uid()::text
                OR public.is_privileged_user()
            )
        )
        OR (
            bucket_id = 'attendance-snapshots'
            AND public.can_access_attendance_settings()
        )
    );
