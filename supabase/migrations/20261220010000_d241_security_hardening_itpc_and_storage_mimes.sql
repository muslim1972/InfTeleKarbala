-- D241: Security Hardening (C24 itpc.users RLS + C4 Storage Buckets MIME & Size Limits)

-- 1. Restrict itpc.users INSERT and DELETE to authorized admins only
-- (Normal user provisioning on capacity grant happens via SECURITY DEFINER trigger trg_sync_capacities_user)
DROP POLICY IF EXISTS itpc_users_insert ON itpc.users;
DROP POLICY IF EXISTS itpc_users_delete ON itpc.users;

CREATE POLICY itpc_users_insert ON itpc.users
  FOR INSERT TO authenticated
  WITH CHECK (
    ((itpc.get_my_role() = 'admin'::text) AND (governorate = public.get_my_governorate()))
    OR (public.get_my_admin_role() = ANY (ARRAY['developer'::text, 'general'::text]))
  );

CREATE POLICY itpc_users_delete ON itpc.users
  FOR DELETE TO authenticated
  USING (
    ((itpc.get_my_role() = 'admin'::text) AND (governorate = public.get_my_governorate()))
    OR (public.get_my_admin_role() = ANY (ARRAY['developer'::text, 'general'::text]))
  );

-- 2. Enforce strict allowed_mime_types and file_size_limit on the remaining 8 buckets
-- Blocks active HTML/XHTML/SVG/JS uploads at the storage layer (Defense-in-Depth for C4)
UPDATE storage.buckets
SET file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']
WHERE id = 'avatar-images';

UPDATE storage.buckets
SET file_size_limit = 10485760,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif']
WHERE id = 'image-message';

UPDATE storage.buckets
SET file_size_limit = 10485760,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
WHERE id = 'order-image';

UPDATE storage.buckets
SET file_size_limit = 15728640,
    allowed_mime_types = ARRAY['audio/webm', 'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/aac', 'audio/x-m4a', 'video/webm']
WHERE id = 'voice-messages';

UPDATE storage.buckets
SET file_size_limit = 52428800,
    allowed_mime_types = ARRAY['audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/webm', 'audio/wav']
WHERE id = 'quran';

UPDATE storage.buckets
SET file_size_limit = 52428800,
    allowed_mime_types = ARRAY[
      'application/pdf',
      'image/jpeg',
      'image/png',
      'image/webp',
      'video/mp4',
      'video/webm',
      'audio/mpeg',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    ]
WHERE id = 'Lectures';

UPDATE storage.buckets
SET file_size_limit = 26214400,
    allowed_mime_types = ARRAY[
      'application/pdf',
      'image/jpeg',
      'image/png',
      'image/webp',
      'text/plain',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    ]
WHERE id = 'knowledge';

UPDATE storage.buckets
SET file_size_limit = 26214400,
    allowed_mime_types = ARRAY[
      'application/pdf',
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/gif',
      'audio/webm',
      'audio/mpeg',
      'audio/ogg',
      'audio/mp4',
      'text/plain',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'application/zip',
      'application/x-zip-compressed'
    ]
WHERE id = 'chat-files';
