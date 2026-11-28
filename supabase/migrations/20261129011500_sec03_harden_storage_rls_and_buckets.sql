-- ====================================================================
-- SEC-03: Hardening Supabase Storage Buckets and storage.objects RLS
-- Migration: 20261129011500_sec03_harden_storage_rls_and_buckets.sql
-- Closes:
--   1. Anonymous listing of files (dumping attendance snapshots & avatars)
--   2. Anonymous uploading to avatar-images, attendance-snapshots, order-image
--   3. Anonymous updating and deleting of administrative order images & media
-- ====================================================================

-- 1. Tighten table-level privileges on storage schema
REVOKE ALL ON storage.buckets FROM anon, PUBLIC;
GRANT SELECT ON storage.buckets TO authenticated;

REVOKE ALL ON storage.objects FROM anon, PUBLIC;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON storage.objects FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO authenticated;

-- Ensure RLS is active
ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

-- 2. Drop all existing 29 legacy policies on storage.objects
DO $$
DECLARE
    pol record;
BEGIN
    FOR pol IN
        SELECT policyname
        FROM pg_policies
        WHERE schemaname = 'storage' AND tablename = 'objects'
    LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON storage.objects;', pol.policyname);
    END LOOP;
END $$;

-- 3. Drop all legacy policies on storage.buckets
DO $$
DECLARE
    pol record;
BEGIN
    FOR pol IN
        SELECT policyname
        FROM pg_policies
        WHERE schemaname = 'storage' AND tablename = 'buckets'
    LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON storage.buckets;', pol.policyname);
    END LOOP;
END $$;

-- 4. Buckets policy (authenticated only)
CREATE POLICY sec03_buckets_select_authenticated ON storage.buckets
    FOR SELECT TO authenticated
    USING (true);

-- 5. Objects SELECT policy (strictly authenticated; NO anon listing permitted)
CREATE POLICY sec03_objects_select_authenticated ON storage.objects
    FOR SELECT TO authenticated
    USING (
        bucket_id IN ('avatar-images', 'order-image', 'Lectures', 'knowledge', 'quran')
        OR (
            bucket_id IN ('chat-files', 'image-message', 'voice-messages')
            AND (
                (storage.foldername(name))[1] = auth.uid()::text
                OR EXISTS (
                    SELECT 1 FROM public.conversation_members cm
                    JOIN public.messages m ON m.conversation_id = cm.conversation_id
                    WHERE cm.user_id = auth.uid() AND m.file_path = storage.objects.name
                )
                OR public.is_privileged_user()
            )
        )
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
                public.is_privileged_user()
                OR public.is_kiosk_user()
                OR name LIKE (auth.uid()::text || '%')
                OR (storage.foldername(name))[1] = auth.uid()::text
            )
        )
    );

-- 6. Objects INSERT policies (per bucket, validated extensions and owners)

-- 6.1 attendance-snapshots: authenticated employee or kiosk with attendance access
CREATE POLICY sec03_objects_insert_attendance ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (
        bucket_id = 'attendance-snapshots'
        AND lower(coalesce(storage.extension(name), '')) IN ('webp', 'jpg', 'jpeg', 'png')
        AND (
            public.is_kiosk_user()
            OR public.is_privileged_user()
            OR EXISTS (
                SELECT 1 FROM public.profiles
                WHERE id = auth.uid() AND (has_attendance_access = true OR role = 'employee' OR admin_role IS NOT NULL)
            )
        )
    );

-- 6.2 avatar-images: authenticated user for their own avatar
CREATE POLICY sec03_objects_insert_avatar ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (
        bucket_id = 'avatar-images'
        AND lower(coalesce(storage.extension(name), '')) IN ('webp', 'jpg', 'jpeg', 'png')
        AND (
            name LIKE (auth.uid()::text || '-%')
            OR name LIKE (auth.uid()::text || '/%')
            OR (storage.foldername(name))[1] = auth.uid()::text
            OR public.is_admin()
        )
    );

-- 6.3 order-image: authenticated user inserting official order image/pdf
CREATE POLICY sec03_objects_insert_order_image ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (
        bucket_id = 'order-image'
        AND lower(coalesce(storage.extension(name), '')) IN ('webp', 'jpg', 'jpeg', 'png', 'pdf')
    );

-- 6.4 leave-order-attachments: authenticated user in their own folder or privileged HR
CREATE POLICY sec03_objects_insert_leave_order ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (
        bucket_id = 'leave-order-attachments'
        AND lower(coalesce(storage.extension(name), '')) IN ('webp', 'jpg', 'jpeg', 'png', 'pdf')
        AND (
            (storage.foldername(name))[1] = auth.uid()::text
            OR public.is_privileged_user()
        )
    );

-- 6.5 chat-files, image-message, voice-messages: authenticated user in their own folder
CREATE POLICY sec03_objects_insert_chat_media ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (
        bucket_id IN ('chat-files', 'image-message', 'voice-messages')
        AND (storage.foldername(name))[1] = auth.uid()::text
    );

-- 6.6 Lectures: lecturer or admin only
CREATE POLICY sec03_objects_insert_lectures ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (
        bucket_id = 'Lectures'
        AND (
            public.is_admin()
            OR EXISTS (
                SELECT 1 FROM public.profiles
                WHERE id = auth.uid() AND (is_promotion_lecturer = true OR is_training_supervisor = true)
            )
        )
    );

-- 7. Objects UPDATE policies

-- 7.1 avatar-images: owner or admin
CREATE POLICY sec03_objects_update_avatar ON storage.objects
    FOR UPDATE TO authenticated
    USING (
        bucket_id = 'avatar-images'
        AND (
            name LIKE (auth.uid()::text || '-%')
            OR name LIKE (auth.uid()::text || '/%')
            OR (storage.foldername(name))[1] = auth.uid()::text
            OR public.is_admin()
        )
    );

-- 7.2 order-image: privileged admin/HR only
CREATE POLICY sec03_objects_update_order_image ON storage.objects
    FOR UPDATE TO authenticated
    USING (
        bucket_id = 'order-image'
        AND public.is_privileged_user()
    );

-- 7.3 leave-order-attachments: owner or privileged HR
CREATE POLICY sec03_objects_update_leave_order ON storage.objects
    FOR UPDATE TO authenticated
    USING (
        bucket_id = 'leave-order-attachments'
        AND (
            (storage.foldername(name))[1] = auth.uid()::text
            OR public.is_privileged_user()
        )
    );

-- 7.4 chat media: owner or admin
CREATE POLICY sec03_objects_update_chat_media ON storage.objects
    FOR UPDATE TO authenticated
    USING (
        bucket_id IN ('chat-files', 'image-message', 'voice-messages')
        AND (
            (storage.foldername(name))[1] = auth.uid()::text
            OR public.is_admin()
        )
    );

-- 7.5 Lectures: lecturer or admin
CREATE POLICY sec03_objects_update_lectures ON storage.objects
    FOR UPDATE TO authenticated
    USING (
        bucket_id = 'Lectures'
        AND (
            public.is_admin()
            OR EXISTS (
                SELECT 1 FROM public.profiles
                WHERE id = auth.uid() AND (is_promotion_lecturer = true OR is_training_supervisor = true)
            )
        )
    );

-- 8. Objects DELETE policies

-- 8.1 attendance-snapshots: top supervisor/developer only (write-once audit trail)
CREATE POLICY sec03_objects_delete_attendance ON storage.objects
    FOR DELETE TO authenticated
    USING (
        bucket_id = 'attendance-snapshots'
        AND public.get_my_admin_role() IN ('developer', 'general', 'it_supervisor')
    );

-- 8.2 avatar-images: owner or admin
CREATE POLICY sec03_objects_delete_avatar ON storage.objects
    FOR DELETE TO authenticated
    USING (
        bucket_id = 'avatar-images'
        AND (
            name LIKE (auth.uid()::text || '-%')
            OR name LIKE (auth.uid()::text || '/%')
            OR (storage.foldername(name))[1] = auth.uid()::text
            OR public.is_admin()
        )
    );

-- 8.3 order-image: privileged admin/HR only
CREATE POLICY sec03_objects_delete_order_image ON storage.objects
    FOR DELETE TO authenticated
    USING (
        bucket_id = 'order-image'
        AND public.is_privileged_user()
    );

-- 8.4 leave-order-attachments: owner or privileged HR
CREATE POLICY sec03_objects_delete_leave_order ON storage.objects
    FOR DELETE TO authenticated
    USING (
        bucket_id = 'leave-order-attachments'
        AND (
            (storage.foldername(name))[1] = auth.uid()::text
            OR public.is_privileged_user()
        )
    );

-- 8.5 chat media: owner or admin
CREATE POLICY sec03_objects_delete_chat_media ON storage.objects
    FOR DELETE TO authenticated
    USING (
        bucket_id IN ('chat-files', 'image-message', 'voice-messages')
        AND (
            (storage.foldername(name))[1] = auth.uid()::text
            OR public.is_admin()
        )
    );

-- 8.6 Lectures: lecturer or admin
CREATE POLICY sec03_objects_delete_lectures ON storage.objects
    FOR DELETE TO authenticated
    USING (
        bucket_id = 'Lectures'
        AND (
            public.is_admin()
            OR EXISTS (
                SELECT 1 FROM public.profiles
                WHERE id = auth.uid() AND (is_promotion_lecturer = true OR is_training_supervisor = true)
            )
        )
    );
