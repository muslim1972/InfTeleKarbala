-- Migration: 20261129113000_fix_attendance_snapshots_rls_for_employees.sql
-- Fix attendance snapshots upload and viewing for authenticated employees while maintaining zero-leak security against anonymous visitors.

-- 1. Drop old restricted policies on storage.objects for attendance-snapshots
DROP POLICY IF EXISTS sec03_objects_insert_attendance ON storage.objects;
DROP POLICY IF EXISTS sec03_objects_update_attendance ON storage.objects;

-- 2. INSERT policy: Allow any authenticated employee or kiosk user to upload attendance snapshots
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
                WHERE id = auth.uid()
            )
        )
    );

-- 3. UPDATE policy: Required by Supabase Storage when upsert is used
CREATE POLICY sec03_objects_update_attendance ON storage.objects
    FOR UPDATE TO authenticated
    USING (
        bucket_id = 'attendance-snapshots'
        AND (
            public.is_kiosk_user()
            OR public.is_privileged_user()
            OR EXISTS (
                SELECT 1 FROM public.profiles
                WHERE id = auth.uid()
            )
        )
    )
    WITH CHECK (
        bucket_id = 'attendance-snapshots'
        AND lower(coalesce(storage.extension(name), '')) IN ('webp', 'jpg', 'jpeg', 'png')
    );

-- 4. Re-create SELECT policy to allow authenticated users to view attendance snapshots in timesheets
-- Anon / unauthenticated access remains strictly blocked (0 files readable or listable).
DROP POLICY IF EXISTS sec03_objects_select_scoped ON storage.objects;

CREATE POLICY sec03_objects_select_scoped ON storage.objects
    FOR SELECT TO authenticated
    USING (
        bucket_id IN ('avatar-images', 'order-image', 'leave-order-attachments')
        OR (
            bucket_id IN ('chat-files', 'image-message', 'voice-messages')
            AND (
                (storage.foldername(name))[1] = auth.uid()::text
                OR public.is_privileged_user()
            )
        )
        OR (
            bucket_id = 'attendance-snapshots'
            AND auth.role() = 'authenticated'
        )
        OR (
            bucket_id = 'Lectures'
        )
    );
