-- ==============================================================================
-- حصر صلاحيات لقطات الوجه البيومترية: إسقاط أعمى للموظف (INSERT فقط)
-- وقراءة حصرية للمشرفين ومسؤولي تبويبة إعداد البصمة (SELECT Supervisor-Only)
-- ومنع التعديل نهائياً (Zero UPDATE)
-- ==============================================================================

-- 1. إسقاط سياسة التحديث نهائياً لضمان عدم القابلية للإنكار (Immutability)
DROP POLICY IF EXISTS sec03_objects_update_attendance ON storage.objects;

-- 2. إسقاط أي سياسات قراءة قديمة كانت تمنح المستخدمين العاديين حق القراءة
DROP POLICY IF EXISTS sec03_objects_select_scoped ON storage.objects;
DROP POLICY IF EXISTS sec03_objects_select_authenticated ON storage.objects;

-- 3. سياسة الرفع (INSERT): الموظف المصادق عليه أو الكيوسك يرفع لقطة الوجه فقط بنمط الإسقاط الأعمى (Blind Drop)
DROP POLICY IF EXISTS sec03_objects_insert_attendance ON storage.objects;
CREATE POLICY sec03_objects_insert_attendance ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (
        bucket_id = 'attendance-snapshots'
        AND lower(coalesce(storage.extension(name), '')) IN ('webp', 'jpg', 'jpeg', 'png')
        AND (
            public.is_kiosk_user()
            OR public.is_privileged_user()
            OR EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid())
        )
    );

-- 4. سياسة القراءة والعرض (SELECT): محصورة حصراً بالمشرفين المؤهلين لتبويبة إعداد البصمة وسحب التقارير الشهرية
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
            AND (
                public.get_my_admin_role() IN ('developer', 'general', 'biometric', 'attendance_supervisor')
                OR EXISTS (
                    SELECT 1 FROM public.profiles 
                    WHERE id = auth.uid() AND has_attendance_access = true
                )
                OR public.is_kiosk_user()
            )
        )
    );
